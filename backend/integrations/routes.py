"""
Admin-only CRUD for configured integration instances:

  - Logbook integrations (logbook_integrations_router) — one row per 3rd-
    party logbook/key you want automations able to push to. The api_key is
    never returned in full after creation; GET/list responses carry only
    api_key_last4 so the UI can show "key ending in ...ab12" without
    re-displaying the secret.

  - Webhook integrations (webhook_integrations_router) — one row per
    generic outbound webhook the call_webhook automation action can fire.
    Connection details (url/method/headers) and the JSON body's shape are
    both configured here as structured rows, never as typed JSON — the
    admin builds the shape, the backend is the only thing that ever calls
    json.dumps() on it.

Mount both in main.py:
    app.include_router(logbook_integrations_router, prefix="/api", tags=["logbook-integrations"])
    app.include_router(webhook_integrations_router, prefix="/api", tags=["webhook-integrations"])
"""

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional

from database import get_db
from auth_helper import get_current_user
from integrations.client import check_integration, LogbookAPIError

router = APIRouter(prefix="/admin/logbook-integrations", tags=["logbook-integrations"])
webhook_router = APIRouter(prefix="/admin/webhook-integrations", tags=["webhook-integrations"])


def _require_admin(user) -> None:
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="Admin access required")


class IntegrationIn(BaseModel):
    name:               str                      # stable slug — must match the Logbook-side config.yaml integration name
    display_name:       str
    base_url:           str
    api_key:            Optional[str] = None      # omit/blank on PUT to keep the existing key
    logbook_id:         str
    default_event_type: Optional[str] = None
    default_severity:   Optional[str] = None      # low | medium | high | critical
    priority_map:       dict = {}                 # {"critical": "urgent", ...} — translates Kairos priority terms into this system's own
    enabled:            bool = True


def _mask(row: dict) -> dict:
    out = dict(row)
    key = out.pop("api_key", "") or ""
    out["api_key_last4"] = key[-4:] if len(key) >= 4 else ""
    return out


@router.get("")
def list_integrations(db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    rows = db.execute("SELECT * FROM logbook_integrations ORDER BY display_name").fetchall()
    return [_mask(dict(r)) for r in rows]


@router.post("")
def create_integration(body: IntegrationIn, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    if not body.api_key:
        raise HTTPException(status_code=400, detail="api_key is required when creating an integration")
    row = db.execute(
        """
        INSERT INTO logbook_integrations
            (name, display_name, base_url, api_key, logbook_id, default_event_type, default_severity, priority_map, enabled)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s)
        RETURNING *
        """,
        (body.name, body.display_name, body.base_url, body.api_key, body.logbook_id,
         body.default_event_type, body.default_severity, json.dumps(body.priority_map), body.enabled),
    ).fetchone()
    db.commit()
    return _mask(dict(row))


@router.put("/{integration_id}")
def update_integration(integration_id: int, body: IntegrationIn, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    existing = db.execute("SELECT * FROM logbook_integrations WHERE id=%s", (integration_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="Integration not found")
    # Blank api_key on update means "leave it alone" — the UI never shows
    # the real key back to re-submit, so forcing it to be re-typed on every
    # edit would be a bad trade for marginal extra safety.
    api_key = body.api_key or existing["api_key"]
    row = db.execute(
        """
        UPDATE logbook_integrations SET
            name=%s, display_name=%s, base_url=%s, api_key=%s, logbook_id=%s,
            default_event_type=%s, default_severity=%s, priority_map=%s::jsonb, enabled=%s, updated_at=now()
        WHERE id=%s
        RETURNING *
        """,
        (body.name, body.display_name, body.base_url, api_key, body.logbook_id,
         body.default_event_type, body.default_severity, json.dumps(body.priority_map), body.enabled, integration_id),
    ).fetchone()
    db.commit()
    return _mask(dict(row))


@router.delete("/{integration_id}")
def delete_integration(integration_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    db.execute("DELETE FROM logbook_integrations WHERE id=%s", (integration_id,))
    db.commit()
    return {"ok": True}


@router.post("/{integration_id}/test")
def test_integration(integration_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    """
    GET /logbooks against the 3rd-party API using the stored key — "call
    this first to confirm the setup works" per the integration guide.
    Never raises on a bad key/url; reports ok: false with the real status/
    detail instead, so the admin page can show it inline.
    """
    _require_admin(user)
    row = db.execute("SELECT * FROM logbook_integrations WHERE id=%s", (integration_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Integration not found")
    try:
        status, data = check_integration(dict(row))
        return {"ok": True, "status": status, "data": data}
    except LogbookAPIError as e:
        return {"ok": False, "status": e.status, "detail": e.detail}


# ---------------------------------------------------------------------------
# Webhook integrations (call_webhook automation action)
# ---------------------------------------------------------------------------

class WebhookHeaderRow(BaseModel):
    key:   str
    value: str


class WebhookBodyFieldRow(BaseModel):
    key:            str
    value_template: str = ""   # e.g. "{{task.title}}" — rendered per task at send time


class WebhookIntegrationIn(BaseModel):
    name:         str                       # stable slug, admin's own naming — not matched against anything external
    display_name: str
    url:          str
    method:       str = "POST"              # GET | POST | PUT | PATCH
    headers:      list[WebhookHeaderRow] = []
    body_fields:  list[WebhookBodyFieldRow] = []
    priority_map: dict = {}                 # {"critical": "urgent", ...} — same purpose as the logbook integration's
    enabled:      bool = True


def _headers_list_to_dict(rows: list[WebhookHeaderRow]) -> dict:
    return {r.key: r.value for r in rows if r.key}


def _headers_dict_to_list(headers: dict) -> list:
    return [{"key": k, "value": v} for k, v in (headers or {}).items()]


@webhook_router.get("")
def list_webhook_integrations(db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    rows = db.execute("SELECT * FROM webhook_integrations ORDER BY display_name").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["headers"] = _headers_dict_to_list(d["headers"])
        out.append(d)
    return out


@webhook_router.post("")
def create_webhook_integration(body: WebhookIntegrationIn, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    row = db.execute(
        """
        INSERT INTO webhook_integrations
            (name, display_name, url, method, headers, body_fields, priority_map, enabled)
        VALUES (%s,%s,%s,%s,%s::jsonb,%s::jsonb,%s::jsonb,%s)
        RETURNING *
        """,
        (body.name, body.display_name, body.url, body.method,
         json.dumps(_headers_list_to_dict(body.headers)),
         json.dumps([f.dict() for f in body.body_fields]),
         json.dumps(body.priority_map), body.enabled),
    ).fetchone()
    db.commit()
    out = dict(row)
    out["headers"] = _headers_dict_to_list(out["headers"])
    return out


@webhook_router.put("/{integration_id}")
def update_webhook_integration(integration_id: int, body: WebhookIntegrationIn, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    existing = db.execute("SELECT id FROM webhook_integrations WHERE id=%s", (integration_id,)).fetchone()
    if not existing:
        raise HTTPException(status_code=404, detail="Webhook integration not found")
    row = db.execute(
        """
        UPDATE webhook_integrations SET
            name=%s, display_name=%s, url=%s, method=%s, headers=%s::jsonb,
            body_fields=%s::jsonb, priority_map=%s::jsonb, enabled=%s, updated_at=now()
        WHERE id=%s
        RETURNING *
        """,
        (body.name, body.display_name, body.url, body.method,
         json.dumps(_headers_list_to_dict(body.headers)),
         json.dumps([f.dict() for f in body.body_fields]),
         json.dumps(body.priority_map), body.enabled, integration_id),
    ).fetchone()
    db.commit()
    out = dict(row)
    out["headers"] = _headers_dict_to_list(out["headers"])
    return out


@webhook_router.delete("/{integration_id}")
def delete_webhook_integration(integration_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    _require_admin(user)
    db.execute("DELETE FROM webhook_integrations WHERE id=%s", (integration_id,))
    db.commit()
    return {"ok": True}


@webhook_router.post("/{integration_id}/test")
def test_webhook_integration(integration_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    """
    Fires a REAL request at the configured URL using sample/fake task data —
    unlike the logbook integration's test (which hits a dedicated, side-
    effect-free "confirm setup" endpoint per its API guide), a generic
    webhook has no such safe endpoint by definition, so there's no way to
    check connectivity without actually sending something. The admin page
    labels this plainly as sending a real test payload, not as a silent
    connectivity check.
    """
    _require_admin(user)
    row = db.execute("SELECT * FROM webhook_integrations WHERE id=%s", (integration_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Webhook integration not found")
    from automations.engine import render_template
    from automations.tasks import _send_webhook_request

    integration = dict(row)
    sample_task = {
        "id": 0, "title": "Sample task (test payload)", "status": "open",
        "priority": "high", "project_name": "Test project", "assignee_name": "—",
        "due_date": None, "description": "This is a test payload sent from the Integrations admin page.",
        "event_data": {
            "actor_name": "Test user", "collaborator_name": "Test collaborator",
            "subtask_id": 0, "subtask_title": "Sample sub-task", "comment": "Sample comment",
        },
    }
    body = {}
    for f in integration["body_fields"] or []:
        body[f["key"]] = render_template(f.get("value_template") or "", sample_task, priority_map=integration["priority_map"])
    try:
        status, data = _send_webhook_request(integration, body)
        return {"ok": True, "status": status, "response": data}
    except Exception as e:
        return {"ok": False, "detail": str(e)}
