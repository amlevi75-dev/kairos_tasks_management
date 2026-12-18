# Task templates — install notes

What this adds: a per-project "task template" that auto-creates a task on a
schedule (daily / weekly / specific weekdays / a day of the month, at a
chosen time), plus a UI to manage templates and see/trigger them manually.

Scheduler backend is config-driven, since Taskiq isn't running yet:
`TASK_TEMPLATES_SCHEDULER=apscheduler` today, `=taskiq` once your
`taskiq-pg` broker (from the automation engine) is actually live — the
tick logic itself (`run_due_templates`) doesn't change either way.

## 1. Install the one new dependency

```
pip install apscheduler
```

(Nothing else — no taskiq needed for this feature to work right now.)

## 2. Config

Add to your `.env` / settings, all optional (defaults shown):

```
TASK_TEMPLATES_ENABLED=true
TASK_TEMPLATES_SCHEDULER=apscheduler    # or "taskiq" later
TASK_TEMPLATES_TICK_SECONDS=60
```

Set `TASK_TEMPLATES_ENABLED=false` to switch the whole feature off (routes
still work, nothing fires automatically) — e.g. useful on a staging copy
of the DB so it doesn't spam real users while you test.

## 3. Database

Run `backend/task_templates/schema.sql` against your Postgres DB. It
assumes `projects`, `users`, `categories`, and `tasks` tables already exist
with an integer `id` PK — adjust the FK lines if your column/table names
differ (I didn't have your actual `models.py`/migrations for this feature,
only what I'd already seen of `tasks.py`/`projects.py`).

## 4. Mount the router

In your FastAPI app (wherever you mount `tasks.py`'s router):

```python
from task_templates.routes import router as task_templates_router
app.include_router(task_templates_router)
```

**Two placeholder imports in `routes.py` need swapping for your real ones:**

```python
from ..deps import get_db, get_current_user          # -> your actual dependency module
from ..projects import check_project_access           # -> wherever that already lives in your codebase
```

(`check_project_access` is the same role-hierarchy function from the
`projects.py` you shared earlier — just point the import at its real
location.)

## 5. Start the scheduler

Wherever your app's startup hook lives:

```python
from task_templates.scheduler import init_task_template_scheduler, shutdown_task_template_scheduler

@app.on_event("startup")
def _startup():
    init_task_template_scheduler(get_db_connection)   # your real conn/session factory

@app.on_event("shutdown")
def _shutdown():
    shutdown_task_template_scheduler()
```

That's it for the backend — APScheduler runs in-process, inside the same
Python process as your FastAPI app (no separate worker service needed,
unlike the automation engine's Taskiq worker). Nothing new to deploy with
NSSM/Docker beyond `pip install apscheduler`.

**`_create_task_from_template()` in `service.py`** does a minimal inline
`INSERT INTO tasks`. If you already have a shared `create_task(...)`
function behind your real `POST /tasks` endpoint, swap that in instead —
templates will then get the same notifications/Node-RED hook/activity log
as a manually created task, instead of just a bare row.

## 6. Frontend wiring

Add a "Templates" tab to wherever your project settings UI lives, and
render `<TaskTemplates projectId={...} members={...} categories={...} />`
there. I don't have your actual project-settings component, so this is a
shape, not an exact patch — send it over if you want the literal diff.

## 7. What this covers / doesn't

Covers: full CRUD, daily/weekly/monthly schedules, `{{date}}` title
placeholder, due-date offset, default assignee/priority/category, enable
toggle, manual "Create now", next-5-occurrences preview, and a scheduler
that's safe to run with more than one worker (`FOR UPDATE SKIP LOCKED`)
and self-heals after downtime instead of replaying missed runs.

Doesn't cover: timezone handling beyond a single local wall-clock time
(fine for one on-prem site); real templating beyond the one `{{date}}`
placeholder (e.g. `{{assignee_name}}`) — easy to extend in `_render_title`
if you want more later; and archived-project handling is enforced at the
scheduler level (`WHERE p.archived_at IS NULL`) but not yet surfaced in
the UI (e.g. graying out templates whose project got archived).
