"""
Core task-template logic: computing the next run time, and creating the
task(s) that are due. This module is scheduler-agnostic — scheduler.py
(APScheduler today, Taskiq later) just has to call run_due_templates(db)
on a timer. Nothing in here assumes which one is calling it.

Written against the same raw-SQL / %s-placeholder / dict-row style as
tasks.py. Swap in your real DB import and, if you already have a shared
"create a task" function (used by the normal create-task endpoint),
replace _insert_task_row() with a call to it instead of the inline INSERT
below — that way templates get the same side effects (activity log,
notifications, Node-RED hook, etc.) as a manually created task for free.
"""

from datetime import datetime, timedelta, date
import calendar
import logging

log = logging.getLogger("kairos.task_templates")

# ---------------------------------------------------------------------------
# Schedule math
# ---------------------------------------------------------------------------

def compute_next_run_at(template: dict, after: datetime | None = None) -> datetime:
    """
    Given a template row (dict with schedule_type/time_of_day/days_of_week/
    day_of_month) return the next datetime strictly after `after`
    (defaults to now()) that matches the schedule.

    Local wall-clock time only — no timezone conversion. Fine for a
    single-site, single-timezone deployment; if that ever changes, this is
    the one function that needs to grow a tz argument.
    """
    now = after or datetime.now()
    t = template["time_of_day"]  # datetime.time
    schedule_type = template["schedule_type"]

    if schedule_type == "daily":
        candidate = datetime.combine(now.date(), t)
        if candidate <= now:
            candidate += timedelta(days=1)
        return candidate

    if schedule_type == "weekly":
        days = sorted(template["days_of_week"] or [])
        if not days:
            raise ValueError(f"template {template.get('id')}: weekly schedule with no days_of_week")
        for offset in range(0, 8):
            d = now.date() + timedelta(days=offset)
            if d.weekday() in days:
                candidate = datetime.combine(d, t)
                if candidate > now:
                    return candidate
        # Shouldn't happen (8 days always covers a full week), but keep mypy/sanity happy.
        raise RuntimeError("could not compute next weekly run")

    if schedule_type == "monthly":
        dom = template["day_of_month"]
        if not dom or not (1 <= dom <= 28):
            raise ValueError(f"template {template.get('id')}: day_of_month must be 1-28")
        year, month = now.year, now.month
        candidate = datetime.combine(date(year, month, dom), t)
        if candidate <= now:
            month += 1
            if month > 12:
                month = 1
                year += 1
            candidate = datetime.combine(date(year, month, dom), t)
        return candidate

    raise ValueError(f"unknown schedule_type: {schedule_type!r}")


def preview_next_runs(template: dict, count: int = 5) -> list[datetime]:
    """Used by the UI's 'next N occurrences' preview. Pure function, no DB."""
    out = []
    cursor = datetime.now()
    for _ in range(count):
        cursor = compute_next_run_at(template, after=cursor)
        out.append(cursor)
    return out


# ---------------------------------------------------------------------------
# Tick: find due templates, create their task, reschedule
# ---------------------------------------------------------------------------

def run_due_templates(db) -> int:
    """
    Call this on a timer (every 1-5 minutes). Returns the number of tasks
    created. Safe to call from more than one process/worker concurrently —
    FOR UPDATE SKIP LOCKED means two workers racing on the same tick will
    never create the same task twice; one just gets nothing to do.
    """
    created = 0
    # Everything in one transaction per template: lock the row, create the
    # task, advance next_run_at, commit. If task creation raises, the lock
    # releases and that template is retried on the next tick.
    due = db.execute(
        """
        SELECT tt.*, p.archived AS project_archived
        FROM task_templates tt
        JOIN projects p ON p.id = tt.project_id
        WHERE tt.enabled
          AND tt.next_run_at <= now()
          AND p.archived = 0
        ORDER BY tt.next_run_at
        FOR UPDATE OF tt SKIP LOCKED
        """
    ).fetchall()

    for template in due:
        try:
            task_id = _create_task_from_template(db, template)
            next_run = compute_next_run_at(template, after=datetime.now())
            db.execute(
                """
                UPDATE task_templates
                SET next_run_at = %s, last_created_at = now(), last_created_task_id = %s
                WHERE id = %s
                """,
                (next_run, task_id, template["id"]),
            )
            db.commit()
            created += 1
            log.info("task_templates: created task %s from template %s", task_id, template["id"])
        except Exception:
            db.rollback()
            log.exception("task_templates: failed to run template %s", template["id"])

    return created


def _render_title(title_template: str) -> str:
    return title_template.replace("{{date}}", date.today().strftime("%d-%m-%Y"))


def _create_task_from_template(db, template: dict) -> int:
    """
    TODO: if you have a shared create_task(db, **fields) helper used by the
    normal POST /tasks endpoint, call that here instead so templates get
    the exact same side effects (notifications, Node-RED, activity log) as
    a manually created task. This inline INSERT is a minimal standalone
    fallback so the feature works even before you wire that in.
    """
    title = _render_title(template["title_template"])
    due_date = None
    if template.get("due_offset_days") is not None:
        due_date = date.today() + timedelta(days=template["due_offset_days"])

    row = db.execute(
        """
        INSERT INTO tasks (
            project_id, title, description, assignee_id, priority,
            category_id, due_date, status, created_at
        ) VALUES (%s, %s, %s, %s, %s, %s, %s, 'open', now())
        RETURNING id
        """,
        (
            template["project_id"],
            title,
            template.get("description"),
            template.get("default_assignee_id"),
            template.get("default_priority") or None,   # '' fails tasks_priority_check; NULL is fine
            template.get("default_category_id"),
            due_date,
        ),
    ).fetchone()
    return row["id"]
