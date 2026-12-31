"""
The "Send an email" automation action.

Rule settings (automation_actions.config):
  to_assignee       send to the task's assignee; missing means yes, so rules
                    made before people could be chosen work as they did
  recipient_ids     ids of the people who always get it
  subject_template, body_template

Everyone gets their own message, so recipients don't see each other's address.
"""
import html
import logging

from automations.engine import render_template

log = logging.getLogger("kairos.automations")

TEXT = {
    "en": {"dir": "ltr", "subject": "Task update: {title}", "hello": "Hi {name},", "task": "Task"},
    "he": {"dir": "rtl", "subject": "עדכון משימה: {title}", "hello": "שלום {name},", "task": "משימה"},
}


def _recipients(db, task: dict, cfg: dict) -> list:
    chosen = [int(i) for i in cfg.get("recipient_ids") or []]
    # With nobody chosen the assignee is the only possible recipient.
    if (cfg.get("to_assignee", True) or not chosen) and task.get("assignee_id"):
        chosen.append(task["assignee_id"])
    if not chosen:
        return []
    return db.execute("SELECT id, display_name, email, is_active, COALESCE(language, 'en') AS language "
                      "FROM users WHERE id = ANY(%s) ORDER BY display_name", (chosen,)).fetchall()


def _message(task: dict, cfg: dict, person: dict, old_status, new_status) -> tuple[str, str]:
    t = TEXT["he" if person["language"] == "he" else "en"]
    subject = render_template(cfg.get("subject_template") or t["subject"].format(title="{{task.title}}"), task, old_status, new_status)
    body = html.escape(render_template(cfg.get("body_template") or "", task, old_status, new_status)).replace("\n", "<br>")
    from notifier import task_deep_link
    link = html.escape(task_deep_link(task["id"], task["project_id"]), quote=True)
    page = (f'<div dir="{t["dir"]}" style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;'
            f'text-align:{"right" if t["dir"] == "rtl" else "left"}">'
            f'<p>{t["hello"].format(name=html.escape(person["display_name"] or ""))}</p>'
            f'<p dir="auto">{body}</p>'
            f'<p>{t["task"]}: <a href="{link}"><b>{html.escape(task["title"])}</b></a></p></div>')
    return " ".join(subject.split()), page  # a line break is not allowed in a subject


def send(db, task: dict, cfg: dict, old_status: str | None = None, new_status: str | None = None) -> dict:
    """Send the emails. The result is kept in the rule's run history."""
    from notifier import send_email

    sent, failed, skipped, used = [], [], [], set()
    people = _recipients(db, task, cfg)
    db.commit()  # don't hold a transaction open while the mail server answers
    for person in people:
        name, address = person["display_name"], (person["email"] or "").strip()
        if not person["is_active"]:
            skipped.append(f"{name}: not active")
        elif not address:
            skipped.append(f"{name}: no email address")
        elif address.lower() not in used:
            used.add(address.lower())
            subject, page = _message(task, cfg, person, old_status, new_status)
            (sent if send_email(address, subject, page) else failed).append(name)
    if not people:
        skipped.append("the task has no assignee")
    if skipped or failed:
        log.warning("automations: email for task %s: sent to %s, failed for %s, skipped %s", task["id"], len(sent), failed, skipped)
    # Raising marks the run as failed. After a partial success it would also
    # allow a retry, which would send the same email twice to some people.
    if failed and not sent:
        raise RuntimeError("The email could not be sent to " + ", ".join(failed) + ". See the log for the reason.")
    return {"sent": sent, "failed": failed, "skipped": skipped}
