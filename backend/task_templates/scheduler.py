"""
RETIRED — this file used to run task-template creation + overdue checks on
an in-process APScheduler timer. That's now done by task_templates/tasks.py
instead, scheduled via the shared Taskiq scheduler (taskiq_app.py) rather
than inside the FastAPI process.

Remove the two calls that referenced this file from main.py's lifespan
(init_task_template_scheduler / shutdown_task_template_scheduler) — see the
updated main.py. You can delete this file entirely once that's done; it's
left in place only so a stray import doesn't hard-crash the app if
something still references it.

You can also remove `apscheduler` from your dependencies — nothing uses it
anymore.
"""
