"""
Overdue escalation tick. Shares the same APScheduler job as task_templates
(see task_templates/scheduler.py's _tick(), which calls both) rather than
running its own separate timer.

For each project with an enabled project_overdue_rules row, finds open
tasks whose due_date has passed and that haven't been escalated yet
(task_overdue_escalations has no row for them), then:
  - bumps the task's priority, if the rule names one
  - emails the assignee, if the rule says to and the assignee has an email
  - records the escalation so it never fires twice for the same task

TODO: _send_overdue_email() guesses at a `send_email(to, subject, html_body)`
function in notifier.py based on what was described earlier (SMTP,
fire-and-forget, never raises). If notifier.py's real send_email has a
different signature, or you'd rather this use the same per-recipient
i18n/tx() pattern as notify_task_updated, send me notifier.py and I'll
match it exactly instead of guessing.
"""

import logging

log = logging.getLogger("kairos.project_actions.overdue")


def run_overdue_rules(db) -> int:
    rows = db.execute(
        """
        SELECT t.id AS task_id, t.title, t.priority, t.due_date,
               u.id AS assignee_id, u.email AS assignee_email,
               COALESCE(u.display_name, u.username) AS assignee_name,
               r.escalate_priority, r.notify_assignee
        FROM tasks t
        JOIN project_overdue_rules r ON r.project_id = t.project_id AND r.enabled
        JOIN projects p ON p.id = t.project_id AND p.archived = 0
        LEFT JOIN task_overdue_escalations e ON e.task_id = t.id
        LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.due_date IS NOT NULL
          AND t.due_date != ''
          AND t.due_date::date < CURRENT_DATE
          AND t.status != 'done'
          AND e.task_id IS NULL
        """
    ).fetchall()

    handled = 0
    for row in rows:
        try:
            if row["escalate_priority"] and row["escalate_priority"] != row["priority"]:
                db.execute(
                    "UPDATE tasks SET priority = %s WHERE id = %s",
                    (row["escalate_priority"], row["task_id"]),
                )

            if row["notify_assignee"] and row.get("assignee_email"):
                _send_overdue_email(row)

            # ON CONFLICT DO NOTHING: if two ticks somehow race on the same
            # task, the second insert is a no-op rather than an error.
            db.execute(
                "INSERT INTO task_overdue_escalations (task_id) VALUES (%s) ON CONFLICT (task_id) DO NOTHING",
                (row["task_id"],),
            )
            db.commit()
            handled += 1
        except Exception:
            db.rollback()
            log.exception("project_actions: overdue rule failed for task %s", row["task_id"])

    return handled


def _send_overdue_email(row):
    from notifier import send_email  # TODO: confirm this exists with this signature

    subject = f'Task overdue: {row["title"]}'
    body = (
        f'<p>Hi {row["assignee_name"]},</p>'
        f'<p>The task "<b>{row["title"]}</b>" is overdue.</p>'
    )
    send_email(row["assignee_email"], subject, body)
