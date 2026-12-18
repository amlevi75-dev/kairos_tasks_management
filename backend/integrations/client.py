"""
Thin client for the 3rd-party Logbook integration API (per INTEGRATION_API.md).
Standard-library only (urllib) — no new dependency to install, matching how
the API guide's own Python example is written, and friendly to an air-gapped
box that can't just `pip install requests`.

Auth: both X-API-Key and Authorization: Bearer <key> are sent on every
request, per the guide's section 2 (either header alone is accepted by the
server, but sending both costs nothing and avoids a second round of
guessing if one of them turns out to be the one it actually checks).

All calls are synchronous/blocking (urllib has no async mode) — callers in
an async context (automations/tasks.py) should run these via
asyncio.to_thread(...) rather than awaiting them directly, so a slow/hung
3rd-party server can't block the whole Taskiq worker event loop.
"""

import json
import urllib.error
import urllib.request

DEFAULT_TIMEOUT = 10  # seconds


class LogbookAPIError(Exception):
    """status=0 means a network-level failure (DNS, connection refused,
    timeout) rather than an HTTP error response from the server."""

    def __init__(self, status: int, detail: str):
        self.status = status
        self.detail = detail
        super().__init__(f"Logbook API error {status}: {detail}")


def _request(integration: dict, method: str, path: str, body: dict | None = None, timeout: int = DEFAULT_TIMEOUT):
    url = integration["base_url"].rstrip("/") + path
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "X-API-Key": integration["api_key"],
            "Authorization": f"Bearer {integration['api_key']}",
            "Content-Type": "application/json; charset=utf-8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(raw).get("detail", raw)
        except Exception:
            detail = raw
        raise LogbookAPIError(e.code, detail) from e
    except urllib.error.URLError as e:
        # DNS failure, connection refused, timeout, etc. — never got an
        # HTTP response at all, so there's no status code from the server.
        raise LogbookAPIError(0, str(e.reason)) from e


def check_integration(integration: dict):
    """
    GET /logbooks — "Call this first to confirm the setup works" per the
    guide's section 3. Returns the logbooks this key may write to, their
    custom field definitions, event types and severities. Used by the
    admin page's "Test connection" button.
    """
    return _request(integration, "GET", "/api/integrations/v1/logbooks")


def push_event(
    integration: dict,
    *,
    description: str,
    external_id: str,
    event_type: str | None = None,
    severity: str | None = None,
    custom_fields: dict | None = None,
    reply_to_external_id: str | None = None,
    reply_to_index_id: int | None = None,
):
    """
    POST /logbooks/{logbook_id}/events (guide section 4). `external_id`
    makes retries safe — re-sending the same one returns the existing
    record (duplicate: true) instead of creating a second one, so callers
    MUST pass a stable, deterministic external_id for a given logical send
    (automations/tasks.py scopes it to the specific rule run + action, so
    a genuine retry is deduped but a rule firing again later for the same
    task still creates a new record).
    """
    payload = {"description": description, "external_id": external_id}
    if event_type:
        payload["event_type"] = event_type
    if severity:
        payload["severity"] = severity
    if custom_fields:
        payload["custom_fields"] = custom_fields
    if reply_to_external_id:
        payload["reply_to_external_id"] = reply_to_external_id
    if reply_to_index_id:
        payload["reply_to_index_id"] = reply_to_index_id
    path = f"/api/integrations/v1/logbooks/{integration['logbook_id']}/events"
    return _request(integration, "POST", path, body=payload)
