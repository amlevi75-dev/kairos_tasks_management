"""
Connection checks for Active Directory and the mail server.

reach_*  only opens a connection. Safe to repeat: no password is sent, so it can
         never lock the service account.
test_*   signs in for real, step by step. Runs only when an administrator asks.

Each step is {"step", "ok", "code", "detail"}: `code` picks the text on the page
and `detail` is the server's own words.
"""
import re
import smtplib
import socket
import ssl
import time
from email.mime.text import MIMEText
from urllib.parse import urlparse

from ldap3 import BASE, DSA, SIMPLE, SUBTREE, Connection, Server
from ldap3.core.exceptions import LDAPException, LDAPSocketOpenError

from runtime_settings import smtp_tls

TIMEOUT = 6
# The number Active Directory puts in "data 52e" when it refuses a sign-in.
AD_REASONS = {"525": "no_user", "52e": "bad_password", "530": "not_now", "531": "not_here", "532": "password_expired",
              "533": "disabled", "701": "account_expired", "773": "must_change", "775": "locked"}


def _step(step: str, ok: bool, code: str, detail: str = "") -> dict:
    return {"step": step, "ok": ok, "code": code, "detail": detail.strip()[:300]}


def _result(steps: list[dict]) -> dict:
    return {"ok": all(s["ok"] for s in steps), "steps": steps}


def _knock(host: str, port: int) -> dict:
    start = time.monotonic()
    try:
        socket.create_connection((host, port), timeout=TIMEOUT).close()
    except OSError as e:
        return {"state": "down", "detail": str(e)[:200]}
    return {"state": "ok", "ms": round((time.monotonic() - start) * 1000)}


def reach_ad(cfg: dict) -> dict:
    if not cfg["enabled"]:
        return {"state": "off"}
    url = urlparse(cfg["server"] if "://" in str(cfg["server"]) else f"ldap://{cfg['server']}")
    if not url.hostname:
        return {"state": "off"}
    try:
        port = url.port
    except ValueError:
        return {"state": "down", "detail": "bad port"}
    return _knock(url.hostname, port or (636 if url.scheme == "ldaps" else 389))


def reach_mail(cfg: dict) -> dict:
    return _knock(cfg["host"], int(cfg["port"])) if cfg["host"] else {"state": "off"}


def test_ad(cfg: dict, login_attr: str = "sAMAccountName") -> dict:
    conn = None
    try:
        server = Server(cfg["server"], get_info=DSA, connect_timeout=TIMEOUT)
        conn = Connection(server, user=cfg["user"] or None, password=cfg["password"] or None,
                          authentication=SIMPLE if cfg["user"] else "ANONYMOUS", receive_timeout=TIMEOUT)
        try:
            conn.open()
        except LDAPException as e:
            return _result([_step("connect", False, "unreachable", str(e))])
        steps = [_step("connect", True, "encrypted" if server.ssl else "plain")]
        if not cfg["user"]:
            # Allowed: people can still sign in, but nobody can be looked up.
            return _result(steps + [_step("signin", False, "no_account")])
        if not conn.bind():
            message = str(conn.result.get("message") or conn.result.get("description") or "")
            found = re.search(r"data ([0-9a-f]+)", message)
            return _result(steps + [_step("signin", False, AD_REASONS.get(found.group(1) if found else "", "refused"), message)])
        steps.append(_step("signin", True, "ok"))
        if not conn.search(cfg["base_dn"], "(objectClass=*)", BASE, attributes=["objectClass"]):
            return _result(steps + [_step("search", False, "no_base", str(conn.result.get("description") or ""))])
        conn.search(cfg["base_dn"], f"(&(objectClass=person)({login_attr}=*))", SUBTREE, attributes=[login_attr], size_limit=1)
        return _result(steps + [_step("search", True, "ok") if conn.entries else _step("search", False, "no_users")])
    except LDAPSocketOpenError as e:
        return _result([_step("connect", False, "unreachable", str(e))])
    except LDAPException as e:
        return _result([_step("connect", False, "error", f"{type(e).__name__}: {e}")])
    finally:
        if conn is not None:
            try:
                conn.unbind()
            except Exception:
                pass


def test_mail(cfg: dict, send_to: str | None = None, app_name: str = "Kairos") -> dict:
    """Follows notifier.send_email: TLS and sign-in are used only with a user name."""
    steps = []
    try:
        smtp = smtplib.SMTP(cfg["host"], int(cfg["port"]), timeout=TIMEOUT)
    except (OSError, smtplib.SMTPException) as e:
        return _result([_step("connect", False, "unreachable", str(e))])
    try:
        steps.append(_step("connect", True, "ok"))
        if cfg["user"]:
            try:
                smtp.starttls(context=smtp_tls(cfg.get("service") or "exchange"))
                smtp.login(cfg["user"], cfg["password"])
            except ssl.SSLCertVerificationError as e:
                return _result(steps + [_step("signin", False, "bad_certificate", e.verify_message)])
            except smtplib.SMTPAuthenticationError as e:
                return _result(steps + [_step("signin", False, "refused", _words(e))])
            except smtplib.SMTPNotSupportedError as e:
                return _result(steps + [_step("signin", False, "no_signin", str(e))])
            steps.append(_step("signin", True, "ok"))
        if send_to:
            msg = MIMEText(f"This is a test message from {app_name}. Outgoing mail works.", "plain", "utf-8")
            msg["Subject"], msg["From"], msg["To"] = f"[{app_name}] Test message", cfg["from_address"], send_to
            try:
                smtp.sendmail(cfg["from_address"], [send_to], msg.as_string())
            except smtplib.SMTPSenderRefused as e:
                return _result(steps + [_step("send", False, "sender_refused", _words(e))])
            except smtplib.SMTPRecipientsRefused as e:
                code, text = next(iter(e.recipients.values()))
                return _result(steps + [_step("send", False, "recipient_refused", f"{code} {text.decode(errors='replace')}")])
            steps.append(_step("send", True, "ok", send_to))
        return _result(steps)
    except (OSError, smtplib.SMTPException) as e:
        return _result(steps + [_step("signin" if len(steps) == 1 and cfg["user"] else "send", False, "error", f"{type(e).__name__}: {e}")])
    finally:
        try:
            smtp.quit()
        except (OSError, smtplib.SMTPException):
            pass


def _words(e: smtplib.SMTPResponseException) -> str:
    text = e.smtp_error.decode(errors="replace") if isinstance(e.smtp_error, bytes) else str(e.smtp_error)
    return f"{e.smtp_code} {text}"
