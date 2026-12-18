"""
Taskiq scheduled tick for task templates + the overdue-alerts feature.
Replaces the old APScheduler-based task_templates/scheduler.py.

Runs via the shared Taskiq scheduler process (see taskiq_app.py):
    taskiq scheduler taskiq_app:scheduler

The cron interval below controls both checks' frequency. If you want
different frequencies for templates vs. overdue checks (e.g. templates
checked every minute for precise timing, overdue checked every 30 minutes
since it only matters at day granularity), split this into two separate
@broker.task(schedule=[...]) functions instead — not done here to keep the
first cut simple, since both already ran on one shared tick under
APScheduler too.
"""

import logging

from taskiq_app import broker, db_session
from task_templates.service import run_due_templates
from project_actions.overdue_service import run_overdue_rules

log = logging.getLogger("kairos.task_templates.tasks")


@broker.task(task_name="kairos_scheduled_tick", schedule=[{"cron": "*/5 * * * *"}])
async def scheduled_tick() -> None:
    with db_session() as db:
        try:
            n = run_due_templates(db)
            if n:
                log.info("task_templates: tick created %d task(s)", n)
        except Exception:
            log.exception("task_templates: tick failed")

        # Separate try/except: a bug in one check should never block the other.
        try:
            m = run_overdue_rules(db)
            if m:
                log.info("project_actions: overdue tick handled %d task(s)", m)
        except Exception:
            log.exception("project_actions: overdue tick failed")
