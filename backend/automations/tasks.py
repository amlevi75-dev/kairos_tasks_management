"""
Automation rule execution. Three entry points:

  - dispatch_event(event, task_id, ...)  — called from a one-line hook you
    add to the real task_created / status-changed routes (see INSTALL docs
    for the exact snippet). Loads candidate rules for that event+project,
    evaluates each rule's conditions, and for matches enqueues one
    run_action task PER ACTION (not per rule) — so one failing action
    (e.g. a bad email) never blocks or retries a sibling action (e.g. a
    status change) from the same rule.

  - run_action(run_id, action_id, task_id) — executes exactly one action.
    Retried automatically on failure (up to 3 times) independent of every
    other action.

  - tick_overdue_rules() — a Taskiq-scheduled cron task (runs via the
    shared scheduler, taskiq_app.py) that finds tasks matching any enabled
    "task_overdue" rule and dispatches them the same way, with a
    automation_overdue_fired row ensuring each rule fires at most once per
    task (not every tick for as long as it stays overdue).

TODO: _send_email() guesses at notifier.send_email(to, subject, html_body),
same unconfirmed signature flagged in project_actions/overdue_service.py.
Send me notifier.py once and I'll fix both call sites together.
"""

import asyncio
import json
import logging
from html import escape

from taskiq_app import broker, db_session
from automations.engine import evaluate_condition, build_context, render_template

log = logging.getLogger("kairos.automations")


# ---------------------------------------------------------------------------
# Dispatch (event-triggered: everything except task_overdue)
# ---------------------------------------------------------------------------

@broker.task
async def dispatch_event(
    event: str, task_id: int, old_status: str | None = None, new_status: str | None = None,
    event_data: dict | None = None,
) -> None:
    """event_data: what was added, for collaborator_added / subtask_added /
    comment_added. Carried on the task dict as task["event_data"], where
    build_context() and render_template() read it."""
    with db_session() as db:
        task = _load_task(db, task_id)
        if not task:
            return
        task = {**task, "event_data": event_data}
        ctx = build_context(task, event, old_status=old_status, new_status=new_status)
        rules = _load_candidate_rules(db, event, task["project_id"])

        for rule in rules:
            run_id = _start_run(db, rule["id"], task_id, event)
            matched = evaluate_condition(rule["conditions"], ctx)
            if not matched:
                _finish_run(db, run_id, matched=False, status="not_matched")
                continue
            if rule["dry_run"]:
                _finish_run(db, run_id, matched=True, status="skipped_dry_run")
                continue
            _finish_run(db, run_id, matched=True, status="pending")
            for action in _load_actions(db, rule["id"]):
                await run_action.kiq(
                    run_id=run_id, action_id=action["id"], task_id=task_id,
                    old_status=old_status, new_status=new_status, event_data=event_data,
                )


# ---------------------------------------------------------------------------
# Overdue tick (time-triggered, via the shared Taskiq scheduler)
# ---------------------------------------------------------------------------

@broker.task(task_name="automations_tick_overdue", schedule=[{"cron": "*/15 * * * *"}])
async def tick_overdue_rules() -> None:
    with db_session() as db:
        rules = _load_rules_by_trigger(db, "task_overdue")
        for rule in rules:
            for task in _load_overdue_candidates(db, rule):
                if _already_fired(db, rule["id"], task["id"]):
                    continue

                ctx = build_context(task, "task_overdue")
                run_id = _start_run(db, rule["id"], task["id"], "task_overdue")
                matched = evaluate_condition(rule["conditions"], ctx)
                if not matched:
                    _finish_run(db, run_id, matched=False, status="not_matched")
                    continue

                # Mark fired BEFORE dispatching actions (not after) — if an
                # action crashes, we still don't want this to re-fire every
                # tick for the same task; the run row itself shows the error.
                _mark_fired(db, rule["id"], task["id"])

                if rule["dry_run"]:
                    _finish_run(db, run_id, matched=True, status="skipped_dry_run")
                    continue
                _finish_run(db, run_id, matched=True, status="pending")
                for action in _load_actions(db, rule["id"]):
                    await run_action.kiq(run_id=run_id, action_id=action["id"], task_id=task["id"])


# ---------------------------------------------------------------------------
# Per-action execution (retried independently)
# ---------------------------------------------------------------------------

@broker.task(retry_on_error=True, max_retries=3)
async def run_action(
    run_id: int, action_id: int, task_id: int,
    old_status: str | None = None, new_status: str | None = None,
    event_data: dict | None = None,
) -> None:
    with db_session() as db:
        action = _load_action(db, action_id)
        task = _load_task(db, task_id)
        if not action or not task:
            return
        task = {**task, "event_data": event_data}
        try:
            result = await _execute(db, action, task, run_id, old_status, new_status)
            _append_run_result(db, run_id, {"action_id": action_id, "action_type": action["action_type"], "ok": True, "result": result})
            # Explicit, unconditional success log for every action, per your
            # request — not just failures. One line per action execution.
            log.info(
                "automations: action %s (%s) executed OK for task %s via rule run %s — result=%s",
                action_id, action["action_type"], task_id, run_id, result,
            )
        except Exception as e:
            _append_run_result(db, run_id, {"action_id": action_id, "action_type": action["action_type"], "ok": False, "error": str(e)})
            log.exception("automations: action %s (rule run %s) failed", action_id, run_id)
            raise


async def _execute(db, action: dict, task: dict, run_id: int, old_status: str | None = None, new_status: str | None = None):
    cfg = action["config"] or {}
    action_type = action["action_type"]

    if action_type == "set_priority":
        priority = cfg.get("priority")
        if priority:
            db.execute("UPDATE tasks SET priority = %s, updated_at = now() WHERE id = %s", (priority, task["id"]))
            db.commit()
        return {"priority": priority}

    if action_type == "set_status":
        status = cfg.get("status")
        if status:
            db.execute("UPDATE tasks SET status = %s, updated_at = now() WHERE id = %s", (status, task["id"]))
            db.commit()
        return {"status": status}

    if action_type == "add_comment":
        body = render_template(cfg.get("body_template") or "", task, old_status, new_status)
        # user_id left NULL: these comments are system-generated, not posted
        # by any real user. If you set up a dedicated "automation" user
        # account (see the reporter_id discussion earlier), tell me its id
        # and I'll use it here instead of NULL.
        db.execute(
            "INSERT INTO task_comments (task_id, user_id, body) VALUES (%s, NULL, %s)",
            (task["id"], body),
        )
        db.commit()
        return {"body": body}

    if action_type == "create_task":
        title = render_template(cfg.get("title_template") or "Untitled", task, old_status, new_status)
        project_id = cfg.get("target_project_id") or task["project_id"]
        # category_id must belong to the target project, not whatever
        # project the triggering task happens to be in — a category picked
        # for a different project would otherwise insert a dangling/wrong
        # category_id via the FK. Silently drop it if it doesn't match
        # rather than failing the whole action over a stale rule config.
        category_id = cfg.get("category_id") or None
        if category_id is not None:
            valid = db.execute(
                "SELECT 1 FROM project_categories WHERE id = %s AND project_id = %s",
                (category_id, project_id),
            ).fetchone()
            if not valid:
                category_id = None
        row = db.execute(
            """
            INSERT INTO tasks (project_id, title, assignee_id, priority, status, category_id, created_at)
            VALUES (%s, %s, %s, %s, 'new', %s, now())
            RETURNING id
            """,
            (project_id, title, cfg.get("assignee_id"), cfg.get("priority") or None, category_id),
        ).fetchone()
        db.commit()
        return {"created_task_id": row["id"]}

    if action_type == "send_email":
        from automations.email_action import send
        return await asyncio.to_thread(send, db, task, cfg, old_status, new_status)

    if action_type == "post_logbook_event":
        return await _post_logbook_event(db, task, cfg, run_id, action["id"], old_status, new_status)

    if action_type == "call_webhook":
        return await _call_webhook(db, task, cfg, run_id, action["id"], old_status, new_status)

    log.warning("automations: unknown action_type %r", action_type)
    return None


def _send_email(db, task: dict, cfg: dict, old_status: str | None = None, new_status: str | None = None):
    from notifier import send_email  # TODO: confirm signature — see module docstring

    assignee = db.execute(
        "SELECT email, display_name FROM users WHERE id = %s", (task.get("assignee_id"),)
    ).fetchone()
    if not assignee or not assignee.get("email"):
        return

    subject = render_template(cfg.get("subject_template") or f'Task update: {task["title"]}', task, old_status, new_status)
    # Comment text and names are typed by users and land in an HTML email.
    event_data = {k: escape(v) if isinstance(v, str) else v for k, v in (task.get("event_data") or {}).items()}
    body = render_template(cfg.get("body_template") or "", {**task, "event_data": event_data}, old_status, new_status)
    html = f'<p>Hi {assignee["display_name"]},</p><p>{body}</p><p>Task: <b>{task["title"]}</b></p>'
    send_email(assignee["email"], subject, html)


async def _post_logbook_event(
    db, task: dict, cfg: dict, run_id: int, action_id: int,
    old_status: str | None = None, new_status: str | None = None,
) -> dict:
    """
    Push a record to the 3rd-party Logbook API (integrations/client.py).
    Runs the blocking urllib call in a thread so a slow/hung 3rd-party
    server only stalls this one action, never the worker's event loop.

    external_id is scoped to (run_id, action_id) rather than to the task —
    this is what makes an automatic retry (max_retries=3 on run_action)
    safe/idempotent without also collapsing every future firing of this
    rule against the same task into a single logbook record. E.g. a
    task_status_changed rule that fires on every status change should
    create a NEW logbook entry each time, not just return the first one
    again — different run_id each time ensures that, while retries of the
    SAME run+action reuse the same external_id and so just return the
    existing record (duplicate: true) instead of double-posting.

    Severity precedence: an explicit per-rule override (cfg["severity"])
    wins; otherwise the integration's priority_map translates the task's
    own priority into this logbook's terminology (e.g. Kairos "critical"
    -> their "urgent"); otherwise the integration's default_severity;
    otherwise nothing is sent and the Logbook side's own default applies.
    """
    from integrations.client import push_event, LogbookAPIError

    integration = _load_integration(db, cfg.get("integration_id"))
    if not integration:
        raise RuntimeError(f"Logbook integration {cfg.get('integration_id')!r} not found")
    if not integration["enabled"]:
        raise RuntimeError(f"Logbook integration '{integration['display_name']}' is disabled")

    priority_map = integration.get("priority_map") or {}
    severity = cfg.get("severity") or priority_map.get(task.get("priority") or "") or integration.get("default_severity") or None

    description = render_template(
        cfg.get("description_template") or "{{task.title}}", task,
        old_status, new_status, priority_map,
    )
    external_id = f"kairos-run{run_id}-action{action_id}"

    try:
        status, data = await asyncio.to_thread(
            push_event,
            integration,
            description=description,
            external_id=external_id,
            event_type=cfg.get("event_type") or integration.get("default_event_type") or None,
            severity=severity,
        )
    except LogbookAPIError as e:
        raise RuntimeError(f"Logbook push failed ({e.status}): {e.detail}") from e

    return {
        "status": status,
        "index_id": data.get("index_id"),
        "duplicate": data.get("duplicate", False),
        "external_id": external_id,
        "severity_sent": severity,
    }


def _send_webhook_request(integration: dict, body: dict) -> tuple[int, object]:
    """
    Synchronous send — the only place that ever calls json.dumps() on a
    webhook body. Shared by the call_webhook action (via asyncio.to_thread
    below) and the Integrations admin page's "send test payload" endpoint
    (integrations/routes.py), so both go through identical request-building
    logic. Content-Type defaults to application/json but a header row in
    the integration can override it (e.g. for a form-encoded endpoint that
    expects a raw body_fields["payload"] string instead of a JSON object).
    """
    import json as _json
    import urllib.error
    import urllib.request

    url = integration.get("url")
    if not url:
        raise RuntimeError("webhook integration has no url configured")
    method = (integration.get("method") or "POST").upper()
    headers = {"Content-Type": "application/json; charset=utf-8", **(integration.get("headers") or {})}
    data = _json.dumps(body).encode("utf-8") if body else None

    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            status = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"webhook HTTP {e.code}: {raw[:500]}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"webhook request failed: {e.reason}") from e

    try:
        parsed = _json.loads(raw) if raw else None
    except Exception:
        parsed = None
    return status, (parsed if parsed is not None else raw[:500])


async def _call_webhook(
    db, task: dict, cfg: dict, run_id: int, action_id: int,
    old_status: str | None = None, new_status: str | None = None,
) -> dict:
    """
    Fires a configured webhook_integrations row (admin page, Integrations ->
    Webhooks). The rule only picks which integration to fire — url, method,
    headers, and the JSON body's shape (as key -> value_template rows) all
    live on the integration, built there from structured fields rather than
    typed JSON. Each body field's value_template is rendered per-task here,
    then the assembled dict is the only thing ever json.dumps()'d, by
    _send_webhook_request — nobody, admin or rule author, ever hand-writes
    the JSON itself.

    cfg: { "integration_id": <id> } — that's the whole rule-level config.
    """
    integration = _load_webhook_integration(db, cfg.get("integration_id"))
    if not integration:
        raise RuntimeError(f"Webhook integration {cfg.get('integration_id')!r} not found")
    if not integration["enabled"]:
        raise RuntimeError(f"Webhook integration '{integration['display_name']}' is disabled")

    priority_map = integration.get("priority_map") or {}
    body = {}
    for field in integration.get("body_fields") or []:
        key = field.get("key")
        if not key:
            continue
        body[key] = render_template(field.get("value_template") or "", task, old_status, new_status, priority_map)

    status, response = await asyncio.to_thread(_send_webhook_request, integration, body)
    return {"status": status, "response": response}


# ---------------------------------------------------------------------------
# DB helpers (all plain raw SQL, matching tasks.py's conventions)
# ---------------------------------------------------------------------------

def _load_task(db, task_id):
    row = db.execute(
        """
        SELECT t.*,
               CASE WHEN t.due_date IS NOT NULL AND t.due_date != ''
                    THEN CURRENT_DATE - t.due_date::date
                    ELSE NULL END AS days_overdue,
               a.display_name AS assignee_name,
               p.name         AS project_name
        FROM tasks t
        LEFT JOIN users a ON a.id = t.assignee_id
        JOIN projects p   ON p.id = t.project_id
        WHERE t.id = %s AND t.deleted_at IS NULL
        """,
        (task_id,),
    ).fetchone()
    return row


def _load_candidate_rules(db, event, project_id):
    rows = db.execute(
        """
        SELECT * FROM automation_rules
        WHERE enabled AND trigger_event = %s
          AND (project_id IS NULL OR project_id = %s)
        ORDER BY priority
        """,
        (event, project_id),
    ).fetchall()
    return rows


def _load_rules_by_trigger(db, event):
    return db.execute(
        "SELECT * FROM automation_rules WHERE enabled AND trigger_event = %s ORDER BY priority",
        (event,),
    ).fetchall()


def _load_overdue_candidates(db, rule):
    project_clause = "AND t.project_id = %s" if rule["project_id"] else ""
    params = [rule["project_id"]] if rule["project_id"] else []
    rows = db.execute(
        f"""
        SELECT t.*, (CURRENT_DATE - t.due_date::date) AS days_overdue
        FROM tasks t
        JOIN projects p ON p.id = t.project_id AND p.archived = 0
        WHERE t.due_date IS NOT NULL AND t.due_date != ''
          AND t.due_date::date < CURRENT_DATE
          AND t.status != 'done'
          AND t.deleted_at IS NULL
          {project_clause}
        """,
        params,
    ).fetchall()
    return rows


def _already_fired(db, rule_id, task_id):
    return db.execute(
        "SELECT 1 FROM automation_overdue_fired WHERE rule_id = %s AND task_id = %s",
        (rule_id, task_id),
    ).fetchone() is not None


def _mark_fired(db, rule_id, task_id):
    db.execute(
        "INSERT INTO automation_overdue_fired (rule_id, task_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
        (rule_id, task_id),
    )
    db.commit()


def _load_actions(db, rule_id):
    return db.execute(
        "SELECT * FROM automation_actions WHERE rule_id = %s ORDER BY position", (rule_id,)
    ).fetchall()


def _load_action(db, action_id):
    return db.execute("SELECT * FROM automation_actions WHERE id = %s", (action_id,)).fetchone()


def _load_integration(db, integration_id):
    if not integration_id:
        return None
    return db.execute("SELECT * FROM logbook_integrations WHERE id = %s", (integration_id,)).fetchone()


def _load_webhook_integration(db, integration_id):
    if not integration_id:
        return None
    return db.execute("SELECT * FROM webhook_integrations WHERE id = %s", (integration_id,)).fetchone()


def _start_run(db, rule_id, task_id, event):
    row = db.execute(
        """
        INSERT INTO automation_runs (rule_id, task_id, trigger_event, matched, status, started_at)
        VALUES (%s, %s, %s, false, 'running', now())
        RETURNING id
        """,
        (rule_id, task_id, event),
    ).fetchone()
    db.commit()
    return row["id"]


def _finish_run(db, run_id, matched, status):
    db.execute(
        "UPDATE automation_runs SET matched = %s, status = %s, finished_at = now() WHERE id = %s",
        (matched, status, run_id),
    )
    db.commit()


def _append_run_result(db, run_id, result):
    db.execute(
        """
        UPDATE automation_runs
        SET action_results = COALESCE(action_results, '[]'::jsonb) || %s::jsonb,
            status = CASE WHEN %s THEN status ELSE 'failed' END,
            finished_at = now()
        WHERE id = %s
        """,
        (
            json.dumps([result]),
            result.get("ok", False),
            run_id,
        ),
    )
    db.commit()
