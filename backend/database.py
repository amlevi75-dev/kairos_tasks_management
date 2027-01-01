"""
PostgreSQL connection layer.

Design goals for this rewrite:
  - Every route currently does row["column_name"] on query results (SQLite's
    sqlite3.Row behaviour). psycopg2's RealDictCursor returns plain dicts
    that support the same ["column_name"] access, so route code is
    unaffected by this file's rewrite.
  - FastAPI serves requests concurrently; a single shared connection (as
    SQLite used, with check_same_thread=False as a workaround) is not safe
    or performant against Postgres. A connection pool replaces it.
  - get_db() keeps its exact shape (a generator yielding one connection,
    used via FastAPI's Depends) so route signatures do not change.
"""
import asyncio
import time

import psycopg2
import psycopg2.pool
import psycopg2.extras
from config import settings

_pool = psycopg2.pool.ThreadedConnectionPool(
    minconn=settings.DB_POOL_MIN,
    maxconn=settings.DB_POOL_MAX,
    host=settings.DB_HOST,
    port=settings.DB_PORT,
    dbname=settings.DB_NAME,
    user=settings.DB_USER,
    password=settings.DB_PASSWORD,
    sslmode=settings.DB_SSLMODE,
    cursor_factory=psycopg2.extras.RealDictCursor,
)


class _ConnWrapper:
    """
    Thin wrapper so route code's db.execute(sql, params).fetchone()/.fetchall()
    calling convention — copied from sqlite3.Connection.execute(), which
    returns a cursor directly — keeps working unchanged against psycopg2,
    where conn.execute() does not exist and a cursor must be created first.

    This is the one piece of "shim" in this file. Everything else is a
    straight rewrite; this exists purely to avoid touching the ~150
    db.execute(...) call sites across 11 route files for a calling-convention
    difference that has nothing to do with SQL dialect.
    """
    def __init__(self, conn):
        self._conn = conn

    def execute(self, sql, params=None):
        cur = self._conn.cursor()
        cur.execute(sql, params or ())
        return cur

    def commit(self):
        self._conn.commit()

    def rollback(self):
        self._conn.rollback()

    def close(self):
        self._conn.close()

    # Rarely used directly, but keep the escape hatch available.
    @property
    def raw(self):
        return self._conn


POOL_WAIT_SECONDS = 5


def _checkout():
    """
    A pooled connection, waiting briefly when all are in use. psycopg2's pool
    raises at once instead of queueing, so a short burst became HTTP 500s.
    Never waits on an event loop thread (the Taskiq worker): that would block
    the very coroutines that have to give a connection back.
    """
    try:
        asyncio.get_running_loop()
        may_wait = False
    except RuntimeError:
        may_wait = True
    deadline = time.monotonic() + POOL_WAIT_SECONDS
    while True:
        try:
            return _pool.getconn()
        except psycopg2.pool.PoolError:
            if _pool.closed or not may_wait or time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def get_db():
    conn = _checkout()
    try:
        yield _ConnWrapper(conn)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        _pool.putconn(conn)


def init_db():
    """
    Creates the schema if it does not already exist. Run once against a
    fresh database; safe to re-run (every statement is IF NOT EXISTS).

    This replaces both the original SQLite init_db() AND the eleven
    migrate_v1_*.py scripts that accumulated on top of it — this is the
    schema as it stands today, not a replay of its SQLite history. See
    migrate_to_postgres.py for moving existing data into this schema.

    task_templates / project_overdue_rules / task_overdue_escalations were
    added alongside the task-templates and project-actions features — folded
    in here (rather than left as standalone schema.sql files someone has to
    remember to run) so a brand-new environment gets them automatically,
    same as every other table.
    """
    conn = _pool.getconn()
    try:
        cur = conn.cursor()
        cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id            SERIAL PRIMARY KEY,
            username      TEXT UNIQUE NOT NULL,
            display_name  TEXT NOT NULL,
            email         TEXT NOT NULL,
            is_admin      INTEGER DEFAULT 0,
            is_active     INTEGER DEFAULT 1,
            auth_source   TEXT DEFAULT 'ad',
            password_hash TEXT,
            created_at    TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS projects (
            id          SERIAL PRIMARY KEY,
            name        TEXT NOT NULL,
            description TEXT,
            owner_id    INTEGER NOT NULL REFERENCES users(id),
            color       TEXT DEFAULT '#3B82F6',
            archived    INTEGER DEFAULT 0,
            created_at  TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS project_members (
            project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role        TEXT NOT NULL CHECK(role IN ('owner','member','viewer','light_member')),
            PRIMARY KEY (project_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS project_categories (
            id         SERIAL PRIMARY KEY,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name       TEXT NOT NULL,
            color      TEXT DEFAULT '#64748b',
            position   INTEGER DEFAULT 0,
            UNIQUE(project_id, name)
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id            SERIAL PRIMARY KEY,
            project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            title         TEXT NOT NULL,
            description   TEXT,
            status        TEXT NOT NULL DEFAULT 'new'
                          CHECK(status IN ('new','open','in_progress','done')),
            priority      TEXT DEFAULT 'medium'
                          CHECK(priority IN ('low','medium','high','critical')),
            assignee_id   INTEGER REFERENCES users(id),
            reporter_id   INTEGER REFERENCES users(id),
            requester_id  INTEGER REFERENCES users(id),
            request_text  TEXT,
            start_date    TEXT,
            due_date      TEXT,
            position      INTEGER DEFAULT 0,
            source        TEXT DEFAULT 'web',
            parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
            category_id   INTEGER REFERENCES project_categories(id) ON DELETE SET NULL,
            deleted_at    TIMESTAMP,
            created_at    TIMESTAMP DEFAULT now(),
            updated_at    TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS task_comments (
            id          SERIAL PRIMARY KEY,
            task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            user_id     INTEGER REFERENCES users(id),
            body        TEXT NOT NULL,
            created_at  TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS task_attachments (
            id          SERIAL PRIMARY KEY,
            task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            filename    TEXT NOT NULL,
            stored_name TEXT NOT NULL,
            size        INTEGER NOT NULL,
            uploaded_by INTEGER REFERENCES users(id),
            created_at  TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS task_dependencies (
            id            SERIAL PRIMARY KEY,
            task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            depends_on_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            dep_type      TEXT NOT NULL DEFAULT 'finish_to_start',
            created_at    TIMESTAMP DEFAULT now(),
            UNIQUE(task_id, depends_on_id)
        );

        CREATE TABLE IF NOT EXISTS task_collaborators (
            task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            added_by   INTEGER REFERENCES users(id),
            added_at   TIMESTAMP DEFAULT now(),
            PRIMARY KEY (task_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS project_field_definitions (
            id         SERIAL PRIMARY KEY,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            label      TEXT NOT NULL,
            field_type TEXT NOT NULL DEFAULT 'text'
                       CHECK(field_type IN ('text','number','date','list')),
            options    TEXT,
            required   INTEGER DEFAULT 0,
            position   INTEGER DEFAULT 0,
            filterable INTEGER DEFAULT 1,
            created_at TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS task_field_values (
            id         SERIAL PRIMARY KEY,
            task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            field_id   INTEGER NOT NULL REFERENCES project_field_definitions(id) ON DELETE CASCADE,
            value      TEXT,
            updated_at TIMESTAMP DEFAULT now(),
            UNIQUE(task_id, field_id)
        );

        CREATE TABLE IF NOT EXISTS saved_views (
            id         SERIAL PRIMARY KEY,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            user_id    INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
            name       TEXT NOT NULL,
            filters    TEXT NOT NULL,
            position   INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT now(),
            UNIQUE(project_id, user_id, name)
        );

        CREATE TABLE IF NOT EXISTS notifications (
            id          SERIAL PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id),
            task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
            message     TEXT NOT NULL,
            read        INTEGER DEFAULT 0,
            created_at  TIMESTAMP DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS sessions (
            token       TEXT PRIMARY KEY,
            user_id     INTEGER NOT NULL REFERENCES users(id),
            expires_at  TIMESTAMP NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_project      ON tasks(project_id);
        CREATE INDEX IF NOT EXISTS idx_tasks_assignee     ON tasks(assignee_id);
        CREATE INDEX IF NOT EXISTS idx_tasks_parent       ON tasks(parent_task_id);
        CREATE INDEX IF NOT EXISTS idx_task_collab_user   ON task_collaborators(user_id);
        CREATE INDEX IF NOT EXISTS idx_saved_views_lookup ON saved_views(project_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_user      ON sessions(user_id);
        -- The task list counts comments per task and is polled every few seconds.
        CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id);
        CREATE INDEX IF NOT EXISTS idx_task_deps_blocker  ON task_dependencies(depends_on_id);
        CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);

        -- UI / email language per user ('en' or 'he')
        ALTER TABLE users ADD COLUMN IF NOT EXISTS language TEXT DEFAULT 'en';

        -- Task templates: project-level recurring task definitions that
        -- auto-create a task on a schedule (see task_templates/).
        CREATE TABLE IF NOT EXISTS task_templates (
            id                   SERIAL PRIMARY KEY,
            project_id           INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name                 TEXT NOT NULL,
            title_template       TEXT NOT NULL,
            description          TEXT,
            default_assignee_id  INTEGER REFERENCES users(id),
            default_priority     TEXT,
            default_category_id  INTEGER REFERENCES project_categories(id) ON DELETE SET NULL,
            due_offset_days      INTEGER,
            schedule_type        TEXT NOT NULL CHECK (schedule_type IN ('daily', 'weekly', 'monthly')),
            time_of_day          TIME NOT NULL,
            days_of_week         INTEGER[],
            day_of_month         INTEGER,
            enabled              BOOLEAN NOT NULL DEFAULT true,
            next_run_at          TIMESTAMP NOT NULL,
            last_created_at      TIMESTAMP,
            last_created_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
            created_by           INTEGER NOT NULL REFERENCES users(id),
            created_at           TIMESTAMP NOT NULL DEFAULT now(),
            updated_at           TIMESTAMP NOT NULL DEFAULT now()
        );

        CREATE INDEX IF NOT EXISTS idx_task_templates_next_run ON task_templates (next_run_at) WHERE enabled;
        CREATE INDEX IF NOT EXISTS idx_task_templates_project  ON task_templates (project_id);

        -- Project actions: per-project "overdue" rule (email + priority
        -- escalation), plus a dedupe table so it fires once per task
        -- (see project_actions/).
        CREATE TABLE IF NOT EXISTS project_overdue_rules (
            project_id        INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
            enabled           BOOLEAN NOT NULL DEFAULT false,
            notify_assignee   BOOLEAN NOT NULL DEFAULT true,
            escalate_priority TEXT,
            updated_at        TIMESTAMP NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS task_overdue_escalations (
            task_id      INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            escalated_at TIMESTAMP NOT NULL DEFAULT now()
        );

        -- Automation rule engine: trigger/condition/action rules on task
        -- events (see automations/).
        CREATE TABLE IF NOT EXISTS automation_rules (
            id             SERIAL PRIMARY KEY,
            name           TEXT NOT NULL,
            project_id     INTEGER REFERENCES projects(id) ON DELETE CASCADE,  -- NULL = applies to all projects
            trigger_event  TEXT NOT NULL CHECK (trigger_event IN ('task_created','task_status_changed','task_overdue','collaborator_added','subtask_added','comment_added')),
            conditions     JSONB NOT NULL DEFAULT '{"op":"AND","conditions":[]}'::jsonb,
            enabled        BOOLEAN NOT NULL DEFAULT true,
            dry_run        BOOLEAN NOT NULL DEFAULT false,
            priority       INTEGER NOT NULL DEFAULT 100,
            created_by     INTEGER NOT NULL REFERENCES users(id),
            created_at     TIMESTAMP NOT NULL DEFAULT now(),
            updated_at     TIMESTAMP NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS automation_actions (
            id          SERIAL PRIMARY KEY,
            rule_id     INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
            position    INTEGER NOT NULL DEFAULT 0,
            action_type TEXT NOT NULL CHECK (action_type IN ('create_task','send_email','add_comment','set_priority','set_status','post_logbook_event','call_webhook')),
            config      JSONB NOT NULL DEFAULT '{}'::jsonb
        );

        CREATE TABLE IF NOT EXISTS automation_runs (
            id              SERIAL PRIMARY KEY,
            rule_id         INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
            task_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
            trigger_event   TEXT NOT NULL,
            matched         BOOLEAN NOT NULL DEFAULT false,
            status          TEXT NOT NULL DEFAULT 'running',
            action_results  JSONB,
            error           TEXT,
            started_at      TIMESTAMP NOT NULL DEFAULT now(),
            finished_at     TIMESTAMP
        );

        -- Dedupe for the task_overdue trigger: fires at most once per
        -- (rule, task) pair instead of every tick for as long as it's overdue.
        CREATE TABLE IF NOT EXISTS automation_overdue_fired (
            rule_id   INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
            task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            fired_at  TIMESTAMP NOT NULL DEFAULT now(),
            PRIMARY KEY (rule_id, task_id)
        );

        CREATE INDEX IF NOT EXISTS idx_automation_rules_trigger ON automation_rules (trigger_event) WHERE enabled;
        CREATE INDEX IF NOT EXISTS idx_automation_runs_rule     ON automation_runs (rule_id, started_at DESC);

        -- Configured instances of the 3rd-party Logbook integration API
        -- (see integrations/client.py). One row per logbook/key pair —
        -- several can exist if different automation rules push to
        -- different logbooks.
        CREATE TABLE IF NOT EXISTS logbook_integrations (
            id                 SERIAL PRIMARY KEY,
            name               TEXT NOT NULL UNIQUE,  -- stable slug, must match the Logbook-side config.yaml integration name
            display_name       TEXT NOT NULL,
            base_url           TEXT NOT NULL,
            api_key            TEXT NOT NULL,
            logbook_id         TEXT NOT NULL,          -- UUID string on the Logbook side
            default_event_type TEXT,
            default_severity   TEXT CHECK (default_severity IS NULL OR default_severity IN ('low','medium','high','critical')),
            -- Translates Kairos's own priority terms into this logbook's
            -- terminology for {{task.mapped_priority}} and for the severity
            -- sent on a push, e.g. {"critical": "urgent", "high": "high",
            -- "medium": "normal", "low": "low"}. Keys/values are free text —
            -- not constrained to Kairos's own priority set, since the whole
            -- point is translating INTO whatever the other system expects.
            priority_map       JSONB NOT NULL DEFAULT '{}'::jsonb,
            enabled            BOOLEAN NOT NULL DEFAULT true,
            created_at         TIMESTAMP NOT NULL DEFAULT now(),
            updated_at         TIMESTAMP NOT NULL DEFAULT now()
        );

        -- Configured instances of a generic outbound webhook (the
        -- call_webhook automation action). Unlike the ad hoc per-rule
        -- url/headers/body this replaces, the connection (url, method,
        -- headers) and the JSON body shape both live here, built from
        -- structured rows in the admin UI rather than typed JSON — a rule
        -- just picks which webhook integration to fire.
        CREATE TABLE IF NOT EXISTS webhook_integrations (
            id                 SERIAL PRIMARY KEY,
            name               TEXT NOT NULL UNIQUE,
            display_name       TEXT NOT NULL,
            url                TEXT NOT NULL,
            method             TEXT NOT NULL DEFAULT 'POST' CHECK (method IN ('GET','POST','PUT','PATCH')),
            -- {"X-API-Key": "...", ...} — built from key/value rows in the
            -- admin UI, Content-Type: application/json is always added
            -- automatically unless a row here overrides it.
            headers            JSONB NOT NULL DEFAULT '{}'::jsonb,
            -- Shape of the JSON body to send, as an ordered list of
            -- {"key": "...", "value_template": "..."} rows — each
            -- value_template is run through render_template() per task, then
            -- the whole thing is assembled into one dict and json.dumps()'d.
            -- This is what lets the admin page avoid ever asking anyone to
            -- type raw JSON: the shape is built from rows, the JSON itself
            -- is only ever produced by the backend.
            body_fields        JSONB NOT NULL DEFAULT '[]'::jsonb,
            -- Same translation purpose as logbook_integrations.priority_map
            -- — exposed to body field templates via {{task.mapped_priority}}.
            priority_map       JSONB NOT NULL DEFAULT '{}'::jsonb,
            enabled            BOOLEAN NOT NULL DEFAULT true,
            created_at         TIMESTAMP NOT NULL DEFAULT now(),
            updated_at         TIMESTAMP NOT NULL DEFAULT now()
        );

        -- Migration: an already-deployed logbook_integrations table (created
        -- before priority_map existed) needs the column added explicitly —
        -- CREATE TABLE IF NOT EXISTS above only applies to a table that
        -- doesn't exist yet. The DEFAULT backfills existing rows to '{}'.
        ALTER TABLE logbook_integrations ADD COLUMN IF NOT EXISTS priority_map JSONB NOT NULL DEFAULT '{}'::jsonb;

        -- Migration: automation_actions.action_type's CHECK constraint was
        -- defined before post_logbook_event/call_webhook existed. CREATE
        -- TABLE IF NOT EXISTS only applies to a table that doesn't exist
        -- yet, so an already-deployed environment keeps its old, narrower
        -- constraint forever unless it's explicitly updated here. Safe to
        -- run every startup: DROP ... IF EXISTS is a no-op once this has
        -- already run once. Postgres' default name for an inline CHECK on
        -- a column is "<table>_<column>_check" — that's what's targeted.
        -- When a task was finished. Kept by a trigger rather than by the routes
        -- because status is written from several places (task form, inline
        -- edit, drag and drop, automation rules in the Taskiq worker).
        ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP;

        CREATE OR REPLACE FUNCTION kairos_set_completed_at() RETURNS trigger AS $$
        BEGIN
            IF NEW.status <> 'done' THEN
                NEW.completed_at := NULL;
            ELSIF TG_OP = 'INSERT' THEN
                NEW.completed_at := COALESCE(NEW.completed_at, now());
            ELSIF OLD.status IS DISTINCT FROM 'done' THEN
                NEW.completed_at := now();
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        DROP TRIGGER IF EXISTS trg_tasks_completed_at ON tasks;
        CREATE TRIGGER trg_tasks_completed_at
            BEFORE INSERT OR UPDATE OF status ON tasks
            FOR EACH ROW EXECUTE FUNCTION kairos_set_completed_at();

        -- Tasks finished before this column existed: the real date was never
        -- recorded, so their last update is the closest estimate. Only ever
        -- touches rows once, since the trigger fills the column from here on.
        UPDATE tasks SET completed_at = COALESCE(updated_at, created_at, now())
        WHERE status = 'done' AND completed_at IS NULL;

        CREATE INDEX IF NOT EXISTS idx_tasks_completed_at   ON tasks(completed_at) WHERE completed_at IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_task_attachments_task ON task_attachments(task_id);

        -- Saved cross-project dashboards, personal to each project owner
        -- (see dashboards/routes.py).
        CREATE TABLE IF NOT EXISTS cross_dashboards (
            id         SERIAL PRIMARY KEY,
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name       TEXT NOT NULL,
            config     JSONB NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT now(),
            updated_at TIMESTAMP NOT NULL DEFAULT now(),
            UNIQUE(user_id, name)
        );

        -- ── Campaign projects (see campaigns/) ──
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS project_type    TEXT NOT NULL DEFAULT 'standard'
            CHECK (project_type IN ('standard','campaign'));
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS start_date      DATE;
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS end_date        DATE;
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS restricted      BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS health_override TEXT CHECK (health_override IN ('at_risk','late'));
        ALTER TABLE projects ADD COLUMN IF NOT EXISTS folder_name     TEXT;
        ALTER TABLE users    ADD COLUMN IF NOT EXISTS is_executive    BOOLEAN NOT NULL DEFAULT false;

        CREATE TABLE IF NOT EXISTS app_settings (
            key   TEXT PRIMARY KEY,
            value JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS project_stages (
            id           SERIAL PRIMARY KEY,
            project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            position     INTEGER NOT NULL DEFAULT 0,
            lead_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
            start_date   DATE,
            due_date     DATE,
            status       TEXT NOT NULL DEFAULT 'not_started'
                         CHECK (status IN ('not_started','active','on_hold','done')),
            completed_at TIMESTAMP,
            folder_name  TEXT NOT NULL,
            created_at   TIMESTAMP NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_project_stages_project ON project_stages(project_id, position);

        CREATE TABLE IF NOT EXISTS stage_links (
            id         SERIAL PRIMARY KEY,
            stage_id   INTEGER NOT NULL REFERENCES project_stages(id) ON DELETE CASCADE,
            label      TEXT NOT NULL,
            path       TEXT NOT NULL,
            created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_stage_links_stage ON stage_links(stage_id);

        CREATE TABLE IF NOT EXISTS stage_templates (
            id         SERIAL PRIMARY KEY,
            name       TEXT NOT NULL UNIQUE,
            stages     JSONB NOT NULL,
            created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP NOT NULL DEFAULT now()
        );

        -- Who uploaded a project file. The files themselves are listed from
        -- the project folder.
        CREATE TABLE IF NOT EXISTS project_files (
            id          SERIAL PRIMARY KEY,
            project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            folder      TEXT NOT NULL,
            filename    TEXT NOT NULL,
            size        BIGINT NOT NULL,
            uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at  TIMESTAMP NOT NULL DEFAULT now(),
            UNIQUE (project_id, folder, filename)
        );

        CREATE TABLE IF NOT EXISTS project_updates (
            id         SERIAL PRIMARY KEY,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            author_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
            body       TEXT NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_project_updates_latest ON project_updates(project_id, created_at DESC);

        -- Which projects each executive sees in the portfolio. None until an
        -- administrator picks them.
        CREATE TABLE IF NOT EXISTS portfolio_projects (
            user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            PRIMARY KEY (user_id, project_id)
        );

        ALTER TABLE tasks ADD COLUMN IF NOT EXISTS stage_id INTEGER REFERENCES project_stages(id) ON DELETE SET NULL;
        CREATE INDEX IF NOT EXISTS idx_tasks_stage ON tasks(stage_id) WHERE stage_id IS NOT NULL;

        -- Keeps tasks.stage_id right whoever writes the task (the form, inline
        -- edit, templates, automation rules in the worker): a subtask is in its
        -- parent's stage, a campaign task without a valid stage goes to the
        -- current one, and a standard project has none.
        CREATE OR REPLACE FUNCTION kairos_set_stage() RETURNS trigger AS $$
        BEGIN
            IF NEW.parent_task_id IS NOT NULL THEN
                SELECT stage_id INTO NEW.stage_id FROM tasks WHERE id = NEW.parent_task_id;
            ELSIF NEW.stage_id IS NULL OR NOT EXISTS (
                SELECT 1 FROM project_stages WHERE id = NEW.stage_id AND project_id = NEW.project_id) THEN
                NEW.stage_id := (
                    SELECT id FROM project_stages WHERE project_id = NEW.project_id
                    ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'not_started' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END,
                             position, id
                    LIMIT 1);
            END IF;
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;

        DROP TRIGGER IF EXISTS trg_tasks_stage ON tasks;
        CREATE TRIGGER trg_tasks_stage
            BEFORE INSERT OR UPDATE OF stage_id, parent_task_id, project_id ON tasks
            FOR EACH ROW EXECUTE FUNCTION kairos_set_stage();

        CREATE OR REPLACE FUNCTION kairos_move_subtasks() RETURNS trigger AS $$
        BEGIN
            UPDATE tasks SET stage_id = NEW.stage_id WHERE parent_task_id = NEW.id;
            RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;

        DROP TRIGGER IF EXISTS trg_tasks_stage_subtasks ON tasks;
        CREATE TRIGGER trg_tasks_stage_subtasks
            AFTER UPDATE OF stage_id ON tasks
            FOR EACH ROW WHEN (OLD.stage_id IS DISTINCT FROM NEW.stage_id)
            EXECUTE FUNCTION kairos_move_subtasks();

        -- Starter templates, added once. Deleting them later is respected.
        INSERT INTO stage_templates (name, stages)
        SELECT v.name, v.stages::jsonb FROM (VALUES
            ('Marketing campaign', '["Brief","Planning","Creative","Production","Launch","Review"]'),
            ('Event',              '["Concept","Invitations","Logistics","Event day","Follow-up"]'),
            ('Recruitment',        '["Requirements","Advertising","Screening","Interviews","Onboarding"]')
        ) AS v(name, stages)
        WHERE NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'stage_templates_seeded')
        ON CONFLICT (name) DO NOTHING;
        INSERT INTO app_settings (key, value) VALUES ('stage_templates_seeded', 'true'::jsonb) ON CONFLICT DO NOTHING;

        -- System page: signs of life from the Taskiq services, and sign-ins.
        CREATE TABLE IF NOT EXISTS service_status (
            service TEXT PRIMARY KEY,
            host    TEXT,
            seen_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE IF NOT EXISTS login_events (
            id      BIGSERIAL PRIMARY KEY,
            user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            at      TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_login_events_at ON login_events(at);

        -- How much the AI help is used and how many proposed tasks are kept.
        -- Numbers only: no task text and no answers.
        CREATE TABLE IF NOT EXISTS ai_usage (
            id       BIGSERIAL PRIMARY KEY,
            user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
            feature  TEXT NOT NULL,
            ok       BOOLEAN NOT NULL,
            ms       INTEGER NOT NULL,
            proposed INTEGER NOT NULL DEFAULT 0,
            created  INTEGER NOT NULL DEFAULT 0,
            at       TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS idx_ai_usage_at ON ai_usage(at);

        -- Every sign-in, by password or SSO, creates a session. Counting here
        -- covers both without touching either sign-in path.
        CREATE OR REPLACE FUNCTION kairos_log_login() RETURNS trigger AS $$
        BEGIN
            INSERT INTO login_events (user_id) VALUES (NEW.user_id);
            RETURN NULL;
        END;
        $$ LANGUAGE plpgsql;
        DROP TRIGGER IF EXISTS trg_sessions_login ON sessions;
        CREATE TRIGGER trg_sessions_login AFTER INSERT ON sessions
            FOR EACH ROW EXECUTE FUNCTION kairos_log_login();

        ALTER TABLE automation_actions DROP CONSTRAINT IF EXISTS automation_actions_action_type_check;
        ALTER TABLE automation_actions ADD CONSTRAINT automation_actions_action_type_check
            CHECK (action_type IN ('create_task','send_email','add_comment','set_priority','set_status','post_logbook_event','call_webhook'));

        -- Same for the triggers added after the table was first deployed.
        ALTER TABLE automation_rules DROP CONSTRAINT IF EXISTS automation_rules_trigger_event_check;
        ALTER TABLE automation_rules ADD CONSTRAINT automation_rules_trigger_event_check
            CHECK (trigger_event IN ('task_created','task_status_changed','task_overdue','collaborator_added','subtask_added','comment_added'));
        """)
        conn.commit()
    finally:
        _pool.putconn(conn)


# AD and mail settings saved on the System page override config.yaml from here
# on, in every process that uses the database.
import runtime_settings  # noqa: E402
runtime_settings.install(settings, _pool)
