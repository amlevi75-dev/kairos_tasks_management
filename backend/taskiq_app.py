"""
Shared Taskiq broker + scheduler for ALL background/scheduled work in this
app: task templates, overdue alerts, and the automation rule engine. One
broker, one DSN, one worker process and one scheduler process serve
everything — there's no need for a separate broker per feature.

This replaces the APScheduler-based scheduling that task templates and
overdue alerts used before (see task_templates/scheduler.py, now retired —
its logic moved to task_templates/tasks.py as Taskiq scheduled tasks).

IMPORTANT — this is an operational change, not just a code change:
APScheduler ran its timer loop *inside* your FastAPI process, so nothing
extra had to be deployed. Taskiq needs two SEPARATE long-running processes,
same category of thing as your FastAPI app itself:

    taskiq worker taskiq_app:broker        # executes tasks
    taskiq scheduler taskiq_app:scheduler  # fires the periodic/cron tasks

Both need to be kept running permanently (systemd/Docker on Linux, NSSM on
Windows — see INSTALL docs). Nothing in main.py starts them for you.
"""

import asyncio
import logging
from contextlib import contextmanager
from urllib.parse import quote

from taskiq import TaskiqScheduler
from taskiq.schedule_sources import LabelScheduleSource
from taskiq_pg.asyncpg import AsyncpgBroker, AsyncpgResultBackend
from config import settings

log = logging.getLogger("kairos.taskiq_app")

# Taskiq's own loggers are chatty at INFO (same issue APScheduler had) —
# keep them at WARNING so only real problems show up.
logging.getLogger("taskiq").setLevel(logging.WARNING)


def _dsn() -> str:
    # Reuses the exact same Postgres connection settings database.py's pool
    # already uses — one source of truth for DB credentials, not a second
    # copy in config.yaml. Quoted, so a password may contain characters such
    # as @ or /.
    return (
        f"postgresql://{quote(str(settings.DB_USER), safe='')}:{quote(str(settings.DB_PASSWORD), safe='')}"
        f"@{settings.DB_HOST}:{settings.DB_PORT}/{settings.DB_NAME}"
    )


result_backend = AsyncpgResultBackend(dsn=_dsn())
broker = AsyncpgBroker(dsn=_dsn()).with_result_backend(result_backend)

scheduler = TaskiqScheduler(
    broker=broker,
    sources=[LabelScheduleSource(broker)],
)


# ---------------------------------------------------------------------------
# Publishing tasks (.kiq(...)) FROM the FastAPI process itself
# ---------------------------------------------------------------------------
#
# `taskiq worker` / `taskiq scheduler` each call broker.startup() for you
# automatically before running anything. But the FastAPI process is a THIRD
# place that touches this same broker — it never consumes tasks, it only
# publishes them (dispatch_event.kiq(...) from the task-created/status-
# changed route hooks) — and nothing calls startup() for it, which is why
# the first attempt raised "Please run startup before kicking."
#
# main.py's lifespan calls `await broker.startup()` once, in FastAPI's own
# main event loop, and stashes that loop here as `main_loop`. A *second*
# subtlety: the asyncpg connection pool broker.startup() opens is bound to
# the loop it was created in. FastAPI's synchronous route functions
# (def create_task(...), not async def) run in a worker thread via
# Starlette's threadpool — NOT on the main loop — so calling
# asyncio.run(dispatch_event.kiq(...)) from there (the original, broken
# approach) spins up a brand-new loop in that thread, which can't touch a
# connection pool that belongs to a different loop.
#
# dispatch() below is the fix: it schedules the coroutine onto main_loop
# from whatever thread it's called from, via run_coroutine_threadsafe,
# which is exactly what that function is for. It returns immediately
# (non-blocking) and gives back a concurrent.futures.Future you can attach
# an error callback to.
main_loop: asyncio.AbstractEventLoop | None = None


def dispatch(coro):
    """
    Schedule an async Taskiq call (e.g. some_task.kiq(...)) from ANY
    thread — in particular, from inside a synchronous FastAPI route
    running in Starlette's threadpool — onto the main event loop where
    broker.startup() ran. Non-blocking; returns a concurrent.futures.Future.
    """
    if main_loop is None:
        raise RuntimeError(
            "taskiq_app.main_loop is not set — broker.startup() hasn't run "
            "yet. Check that main.py's lifespan sets this before serving "
            "requests."
        )
    return asyncio.run_coroutine_threadsafe(coro, main_loop)


@contextmanager
def db_session():
    """
    Taskiq tasks are async functions, but this app's DB layer
    (database._ConnWrapper / get_db()) is a plain synchronous
    psycopg2-backed generator dependency normally driven by FastAPI's
    Depends(). Outside a request there's no FastAPI machinery to drive it,
    so this drives it by hand instead — same technique used for the
    APScheduler migration this replaces.

    Usage:
        with db_session() as db:
            db.execute(...).fetchall()

    The synchronous DB call blocks the worker's event loop for its
    duration. Fine for occasional, short queries in a background worker;
    if task volume ever grows large enough for that to matter, the real
    fix is an async DB driver (asyncpg directly), not a workaround here.
    """
    from database import get_db

    gen = get_db()
    db = next(gen)
    try:
        yield db
    finally:
        try:
            next(gen)
        except StopIteration:
            pass


# ---------------------------------------------------------------------------
# Task module registration
# ---------------------------------------------------------------------------
#
# `taskiq worker taskiq_app:broker` and `taskiq scheduler taskiq_app:scheduler`
# only import the ONE module path you give them on the command line — they
# do not go looking for every other module in the project that happens to
# decorate a function with @broker.task. A task only becomes known to a
# worker/scheduler process if the Python process importing taskiq_app ALSO
# imports the module where that @broker.task function is defined — which is
# exactly what "task ... is not found. Maybe you forgot to import it?" means.
#
# Importing them here, at the bottom of this file (after `broker` above is
# already fully defined), registers every task-module's @broker.task
# functions onto this same broker the moment anything does `import
# taskiq_app` — whether that's the worker CLI, the scheduler CLI, or
# main.py's FastAPI process (which needs automations.tasks imported too,
# since routes/tasks.py's _dispatch_automation_event imports
# automations.tasks.dispatch_event at call time). One place to add a new
# task module in future: this list.
from task_templates import tasks as _task_templates_tasks  # noqa: F401,E402
from automations import tasks as _automations_tasks  # noqa: F401,E402
from admin_system import heartbeat as _heartbeat  # noqa: F401,E402
