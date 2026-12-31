"""The System page: background services, database, sign-ins, AD and mail. Administrators only."""
import logging
import re
import time
from datetime import datetime, timezone
from typing import Literal

import taskiq_app
import runtime_settings
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator

from admin_system import checks
from auth_helper import require_admin
from config import settings
from database import _ConnWrapper as DbConn, _pool, get_db

log = logging.getLogger("kairos.system")
router = APIRouter(prefix="/admin/system")

FRESH_SECONDS = 150  # two missed one-minute heartbeats, and a little slack


# ── Background services ──────────────────────────────────────────────────────

def _services(db: DbConn) -> dict:
    seen = {r["service"]: r for r in db.execute(
        "SELECT service, host, seen_at, EXTRACT(EPOCH FROM now() - seen_at)::int AS age FROM service_status").fetchall()}

    def one(name: str) -> dict:
        r = seen.get(name)
        if not r:
            return {"state": "never", "host": None, "seen_at": None, "age": None}
        return {"state": "ok" if r["age"] <= FRESH_SECONDS else "down", "host": r["host"], "seen_at": r["seen_at"], "age": r["age"]}

    out = {"scheduler": one("scheduler"), "worker": one("worker")}
    # The worker's signal travels through the scheduler. When that is silent,
    # an old worker signal proves nothing.
    if out["worker"]["state"] != "ok" and out["scheduler"]["state"] != "ok":
        out["worker"]["state"] = "unknown"
    queue = {"waiting": 0, "oldest": None}
    if db.execute("SELECT to_regclass('taskiq_messages') AS t").fetchone()["t"]:
        queue = dict(db.execute("SELECT count(*) AS waiting, EXTRACT(EPOCH FROM now() - min(created_at))::int AS oldest "
                                "FROM taskiq_messages WHERE status='pending' AND task_name NOT IN ('kairos_heartbeat', 'kairos_ping')").fetchone())
    return {**out, "queue": queue}


@router.get("/services")
def services(user=Depends(require_admin), db: DbConn = Depends(get_db)):
    return _services(db)


@router.post("/services/check")
def check_worker(user=Depends(require_admin), db: DbConn = Depends(get_db)):
    """Send the worker a job directly and wait a few seconds for it to run."""
    from admin_system.heartbeat import PING, ping
    started = db.execute("SELECT now() AS t").fetchone()["t"]
    db.commit()
    try:
        taskiq_app.dispatch(ping.kiq()).result(timeout=5)
    except Exception as e:
        log.warning("worker check could not be queued: %s", e)
        raise HTTPException(503, "Kairos can't add jobs to the queue. See the Kairos log.")
    answered = False
    for _ in range(24):
        time.sleep(0.25)
        answered = bool(db.execute("SELECT 1 FROM service_status WHERE service='worker' AND seen_at >= %s", (started,)).fetchone())
        db.commit()  # end the transaction, so the next look sees new rows
        if answered:
            break
    if not answered:  # don't leave checks piling up for a worker that is away
        db.execute("DELETE FROM taskiq_messages WHERE task_name=%s AND status='pending'", (PING,))
        db.commit()
    out = _services(db)
    out["worker"]["state"] = "ok" if answered else "down"
    return out


# ── Database ─────────────────────────────────────────────────────────────────

@router.get("/database")
def database_status(user=Depends(require_admin), db: DbConn = Depends(get_db)):
    start = time.monotonic()
    db.execute("SELECT 1").fetchone()
    ms = round((time.monotonic() - start) * 1000, 1)
    r = db.execute("""
        SELECT current_database() AS name, current_user AS "user", current_setting('server_version') AS version,
               pg_database_size(current_database()) AS size, pg_postmaster_start_time() AS started_at,
               current_setting('max_connections')::int AS max_connections,
               (SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend')::int AS connections,
               (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted""").fetchone()
    return {**dict(r), "host": settings.DB_HOST, "port": settings.DB_PORT, "sslmode": settings.DB_SSLMODE, "ms": ms,
            "pool_used": len(getattr(_pool, "_used", ())), "pool_max": settings.DB_POOL_MAX}


# ── Sign-ins ─────────────────────────────────────────────────────────────────

# Weeks start on Sunday; date_trunc('week') starts them on Monday.
_BUCKET = {
    "week":  ("date_trunc('week', {} + interval '1 day') - interval '1 day'", "1 week", 11),
    "month": ("date_trunc('month', {})", "1 month", 11),
    "year":  ("date_trunc('year', {})", "1 year", 4),
}


@router.get("/logins")
def logins(by: Literal["week", "month", "year"] = Query("week"), user=Depends(require_admin), db: DbConn = Depends(get_db)):
    parts = ", ".join(
        f"count(*) FILTER (WHERE at >= {b.format('now()')}) AS {k}, "
        f"count(DISTINCT user_id) FILTER (WHERE at >= {b.format('now()')}) AS {k}_people" for k, (b, _, _) in _BUCKET.items())
    totals = db.execute(f"SELECT {parts}, min(at) AS since FROM login_events").fetchone()
    bucket, step, back = _BUCKET[by]
    rows = db.execute(f"""
        WITH e AS (SELECT {bucket.format('at')} AS p, count(*) AS logins, count(DISTINCT user_id) AS people FROM login_events GROUP BY 1)
        SELECT to_char(g, 'YYYY-MM-DD') AS start, COALESCE(e.logins, 0) AS logins, COALESCE(e.people, 0) AS people
        FROM generate_series({bucket.format('now()')} - {back} * interval '{step}', {bucket.format('now()')}, interval '{step}') g
        LEFT JOIN e ON e.p = g ORDER BY g""").fetchall()
    return {"since": totals["since"], "by": by, "periods": [dict(r) for r in rows],
            "totals": {k: {"logins": totals[k], "people": totals[f"{k}_people"]} for k in _BUCKET}}


# ── AD and mail settings ─────────────────────────────────────────────────────

class _Connection(BaseModel):
    user: str = Field("", max_length=300)
    password: str = Field("", max_length=500)  # empty: keep the one in use
    force: bool = False                        # save although the check failed

    @field_validator("*")
    @classmethod
    def tidy(cls, v, info):
        if not isinstance(v, str) or info.field_name == "password":
            return v
        if re.search(r"[\x00-\x1f\x7f]", v):
            raise ValueError("control characters are not allowed")
        return v.strip()


class ADIn(_Connection):
    enabled: bool = True
    server: str = Field(max_length=300)
    domain: str = Field(max_length=253)
    base_dn: str = Field(max_length=500)


# Online services, all reached by SMTP on port 587 with the key as password.
# "user" is set where the service wants a fixed word instead of an account.
MAIL_SERVICES = {
    "sendgrid": {"host": "smtp.sendgrid.net", "user": "apikey"},
    "resend":   {"host": "smtp.resend.com", "user": "resend"},
    "brevo":    {"host": "smtp-relay.brevo.com"},
    "mailjet":  {"host": "in-v3.mailjet.com"},
    "postmark": {"host": "smtp.postmarkapp.com"},
    "gmail":    {"host": "smtp.gmail.com"},
    "other":    {},
}


class MailIn(_Connection):
    service: Literal["exchange", "sendgrid", "resend", "brevo", "mailjet", "postmark", "gmail", "other"] = "exchange"
    host: str = Field("", max_length=253)
    port: int = Field(25, ge=1, le=65535)
    from_address: str = Field(max_length=320)
    send_to: str = Field("", max_length=320)   # only for the test


def _check_form(group: str, body: _Connection) -> dict:
    """The form as settings, with the password in use filled in when left empty."""
    values = body.model_dump(exclude={"force", "send_to"})
    now = runtime_settings.effective(group)
    if group == "ad":
        if not re.fullmatch(r"ldaps?://[A-Za-z0-9.\-]+(:\d{1,5})?/?", body.server):
            raise HTTPException(400, "The server must look like ldaps://dc01.company.local")
        if body.enabled and not (body.domain and body.base_dn):
            raise HTTPException(400, "Fill in the domain and the base DN")
        address = "server"
    else:
        if body.service != "exchange":
            if not runtime_settings.online_allowed():
                raise HTTPException(403, "Online email services are turned off in config.yaml")
            preset = MAIL_SERVICES[body.service]
            if preset:
                body.host, body.port = preset["host"], 587
            body.user = preset.get("user", body.user)
            if not body.host:
                raise HTTPException(400, "Enter the mail server first")
            if not body.user:
                raise HTTPException(400, "Enter the user name")
            values.update(host=body.host, port=body.port, user=body.user)
        if body.port == 465:
            raise HTTPException(400, "Use port 587. Kairos doesn't support port 465.")
        if body.host and not re.fullmatch(r"[A-Za-z0-9.\-]+", body.host):
            raise HTTPException(400, "Enter the mail server's name only, without http:// or a port")
        if body.host and not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+", body.from_address):
            raise HTTPException(400, "Enter a valid From address")
        address = "host"
    if not body.user:
        values["password"] = ""
    elif not body.password:
        # Never hand the stored password to a different server or account.
        if now["password"] and (str(now[address]).lower() != values[address].lower() or str(now["user"]).lower() != body.user.lower()):
            raise HTTPException(400, "Enter the password again, because the server or the account changed")
        values["password"] = now["password"] or ""
    if group == "mail" and body.service != "exchange" and not values["password"]:
        raise HTTPException(400, "Enter the key")
    return values


def _public(db: DbConn, group: str) -> dict:
    stored, now = runtime_settings.saved(db, group), runtime_settings.effective(group)
    out = {k: v for k, v in now.items() if k != "password"}
    if group == "mail":
        out["service"] = out["service"] or "exchange"
        out["online_allowed"] = runtime_settings.online_allowed()
        out["online_ignored"] = runtime_settings.online_ignored(db)
    return {**out, "has_password": bool(now["password"]), "saved_here": stored is not None,
            "updated_by": (stored or {}).get("updated_by"), "updated_at": (stored or {}).get("updated_at")}


def _run(group: str, values: dict, send_to: str = "") -> dict:
    if group == "ad":
        return checks.test_ad(values, getattr(settings, "AD_LOGIN_ATTR", "sAMAccountName"))
    if not values["host"]:
        raise HTTPException(400, "Enter the mail server first")
    return checks.test_mail(values, send_to or None, settings.APP_NAME)


def _save(db: DbConn, user: dict, group: str, body: _Connection) -> dict:
    values = _check_form(group, body)
    active = values["enabled"] if group == "ad" else bool(values["host"])
    if active and not body.force:
        test = _run(group, values)
        if not test["ok"]:
            return {"saved": False, "test": test}
    password = values.pop("password")
    old = runtime_settings.saved(db, group) or {}
    if body.password or not body.user:
        values["password_encrypted"] = runtime_settings.encrypt(password)
    elif "password_encrypted" in old:
        values["password_encrypted"] = old["password_encrypted"]
    # Otherwise the password still comes from config.yaml.
    runtime_settings.save(db, group, {**values, "updated_by": user["display_name"],
                                      "updated_at": datetime.now(timezone.utc).isoformat()})
    log.info("user %s changed the %s connection settings%s", user["user_id"], group, " without a passing check" if body.force else "")
    return {"saved": True, "settings": _public(db, group)}


Group = Literal["ad", "mail"]


@router.get("/connections")
def connections(user=Depends(require_admin), db: DbConn = Depends(get_db)):
    return {g: _public(db, g) for g in runtime_settings.GROUPS}


@router.get("/connections/{group}/reach")
def reach(group: Group, user=Depends(require_admin)):
    cfg = runtime_settings.effective(group)
    return checks.reach_ad(cfg) if group == "ad" else checks.reach_mail(cfg)


@router.post("/connections/ad/test")
def test_ad(body: ADIn, user=Depends(require_admin)):
    return _run("ad", _check_form("ad", body))


@router.post("/connections/mail/test")
def test_mail(body: MailIn, user=Depends(require_admin)):
    if body.send_to and not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+", body.send_to):
        raise HTTPException(400, "Enter a valid address to send the test to")
    return _run("mail", _check_form("mail", body), body.send_to)


@router.put("/connections/ad")
def save_ad(body: ADIn, user=Depends(require_admin), db: DbConn = Depends(get_db)):
    return _save(db, user, "ad", body)


@router.put("/connections/mail")
def save_mail(body: MailIn, user=Depends(require_admin), db: DbConn = Depends(get_db)):
    return _save(db, user, "mail", body)


@router.delete("/connections/{group}")
def reset(group: Group, user=Depends(require_admin), db: DbConn = Depends(get_db)):
    """Forget what was saved here and use config.yaml again."""
    runtime_settings.reset(db, group)
    log.info("user %s reset the %s connection settings to config.yaml", user["user_id"], group)
    return _public(db, group)
