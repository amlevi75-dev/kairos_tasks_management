-- Task templates: project-level recurring task definitions.
-- Adjust FK column/table names if your projects/users/categories tables differ.

CREATE TABLE IF NOT EXISTS task_templates (
    id                   SERIAL PRIMARY KEY,
    project_id           INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name                 TEXT NOT NULL,                 -- internal label, e.g. "Daily backup check"

    title_template       TEXT NOT NULL,                 -- supports {{date}} placeholder
    description          TEXT,
    default_assignee_id  INTEGER REFERENCES users(id),
    default_priority     TEXT,
    default_category_id  INTEGER REFERENCES categories(id),
    due_offset_days      INTEGER,                        -- nullable: due = created_at + N days

    schedule_type        TEXT NOT NULL CHECK (schedule_type IN ('daily', 'weekly', 'monthly')),
    time_of_day          TIME NOT NULL,                  -- local wall-clock time, e.g. 08:30
    days_of_week         INTEGER[],                       -- weekly only: 0=Mon .. 6=Sun, e.g. {0,2,4}
    day_of_month         INTEGER,                         -- monthly only: 1-28

    enabled              BOOLEAN NOT NULL DEFAULT true,
    next_run_at          TIMESTAMP NOT NULL,
    last_created_at      TIMESTAMP,
    last_created_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,

    created_by           INTEGER NOT NULL REFERENCES users(id),
    created_at           TIMESTAMP NOT NULL DEFAULT now(),
    updated_at           TIMESTAMP NOT NULL DEFAULT now()
);

-- The tick query filters on this; partial index keeps it small even with many disabled/old templates.
CREATE INDEX IF NOT EXISTS idx_task_templates_next_run
    ON task_templates (next_run_at)
    WHERE enabled;

CREATE INDEX IF NOT EXISTS idx_task_templates_project
    ON task_templates (project_id);
