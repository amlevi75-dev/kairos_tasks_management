"""
Connection settings an administrator can change inside Kairos.

The AD, mail and AI settings start from config.yaml. What an administrator saves on
the System page is kept in the database (app_settings) and wins over the file.

install() turns the matching names on the shared `settings` object (AD_SERVER,
SMTP_HOST and so on) into live values. Code that reads settings.AD_SERVER keeps
working unchanged, and every process that imports database.py, the Taskiq worker
included, picks up a change within CACHE_SECONDS without a restart.

config.yaml can rule out online email services:

    email:
      allow_online_service: false

They then disappear from the System page, and one that was saved earlier is no
longer used; Kairos goes back to the mail server in config.yaml. The line is
read when a process starts, so restart Kairos and both Taskiq services.

AI help (an Ollama server on your network) is off until it is set up, here or
on the System page:

    ai:
      enabled: true
      url: "http://ollama-server:11434"
      model: "qwen3:14b"
      context: 8192          # tokens; more allows longer texts and needs more video memory
      timeout_seconds: 90

Passwords are stored encrypted with a key derived from app.secret_key. Changing
secret_key makes them unreadable; they then have to be entered again.
"""
import base64
import hashlib
import json
import logging
import ssl
import threading
import time

import yaml
from cryptography.fernet import Fernet, InvalidToken

log = logging.getLogger("kairos.settings")
CACHE_SECONDS = 15

# group -> {field on the System page: name on the settings object}
GROUPS = {
    "ad":   {"enabled": "AD_ENABLED", "server": "AD_SERVER", "domain": "AD_DOMAIN", "base_dn": "AD_BASE_DN",
             "user": "AD_BIND_USER", "password": "AD_BIND_PASS"},
    "mail": {"host": "SMTP_HOST", "port": "SMTP_PORT", "from_address": "SMTP_FROM",
             "user": "SMTP_USER", "password": "SMTP_PASS", "service": "SMTP_SERVICE"},
    "ai":   {"enabled": "AI_ENABLED", "url": "AI_URL", "model": "AI_MODEL", "context": "AI_CONTEXT", "timeout": "AI_TIMEOUT"},
}

_settings = None
_online_allowed = True
_pool = None
_cache: dict = {}
_expires = 0.0
_loading = threading.Lock()


def _fernet() -> Fernet:
    digest = hashlib.sha256(b"kairos-connection-settings:" + str(_settings.SECRET_KEY).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode()).decode()


def _read_file() -> dict:
    import config
    path = getattr(config, "CONFIG_PATH", None)
    if not path:
        return {}
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _read_online_allowed(file: dict) -> bool:
    value = (file.get("email") or {}).get("allow_online_service", True)
    # A value in quotes, or a typo, must not switch online services on.
    return value is True or str(value).strip().lower() in ("true", "yes", "on", "1")


def online_allowed() -> bool:
    return _online_allowed


def _blocked(group: str, value: dict | None) -> bool:
    """Saved settings for an online service that config.yaml rules out."""
    return bool(value) and group == "mail" and not _online_allowed and value.get("service", "exchange") != "exchange"


def _load() -> dict:
    conn = _pool.getconn()
    try:
        cur = conn.cursor()
        cur.execute("SELECT key, value FROM app_settings WHERE key = ANY(%s)", ([f"connection_{g}" for g in GROUPS],))
        rows = cur.fetchall()
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        _pool.putconn(conn)
    values = {}
    for row in rows:
        group = row["key"].removeprefix("connection_")
        if _blocked(group, row["value"]):
            continue
        for field, name in GROUPS[group].items():
            if field in row["value"]:
                values[name] = row["value"][field]
        if "password_encrypted" in row["value"]:
            try:
                values[GROUPS[group]["password"]] = _fernet().decrypt(row["value"]["password_encrypted"].encode()).decode()
            except InvalidToken:
                log.error("The saved %s password can't be read; app.secret_key has changed. Enter it again on the System page.", group)
                values[GROUPS[group]["password"]] = ""
    return values


def _current() -> dict:
    global _cache, _expires
    if time.monotonic() >= _expires and _loading.acquire(blocking=False):
        try:
            _cache = _load()
        except Exception as e:  # database away, or first start before the table exists: keep the last known values
            log.debug("connection settings not reloaded: %s", e)
        finally:
            _expires = time.monotonic() + CACHE_SECONDS
            _loading.release()
    return _cache


def _live(name: str) -> property:
    def get(self):
        saved = _current()
        if name in saved:
            return saved[name]
        try:
            return self.__dict__[name]
        except KeyError:
            raise AttributeError(name) from None

    def set_(self, value):
        self.__dict__[name] = value

    return property(get, set_)


def install(settings, pool) -> None:
    global _settings, _pool, _online_allowed
    _settings, _pool = settings, pool
    file = _read_file()
    _online_allowed = _read_online_allowed(file)
    ai = file.get("ai") or {}
    settings.AI_ENABLED = ai.get("enabled") is True
    settings.AI_URL = str(ai.get("url") or "").rstrip("/")
    settings.AI_MODEL = str(ai.get("model") or "")
    settings.AI_CONTEXT = int(ai.get("context") or 8192)
    settings.AI_TIMEOUT = int(ai.get("timeout_seconds") or 90)
    names = [n for fields in GROUPS.values() for n in fields.values()]
    settings.__class__ = type("LiveSettings", (settings.__class__,), {n: _live(n) for n in names})


def effective(group: str) -> dict:
    """The values in use now, whichever place they come from. Holds the password."""
    return {field: getattr(_settings, name, "") for field, name in GROUPS[group].items()}


def smtp_tls(service: str | None = None) -> ssl.SSLContext:
    """TLS rules for the mail server: smtp.starttls(context=smtp_tls()).

    An online service is reached over the internet, so its certificate must be
    genuine before the key is sent. An internal Exchange server often has a
    certificate Python doesn't know; there the connection is only encrypted.
    """
    context = ssl.create_default_context()
    if (service or getattr(_settings, "SMTP_SERVICE", "") or "exchange") == "exchange":
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    return context


def _stored(db, group: str) -> dict | None:
    row = db.execute("SELECT value FROM app_settings WHERE key=%s", (f"connection_{group}",)).fetchone()
    return row["value"] if row else None


def saved(db, group: str) -> dict | None:
    """What an administrator saved, or None when config.yaml is in use."""
    value = _stored(db, group)
    return None if _blocked(group, value) else value


def online_ignored(db) -> bool:
    """An online email service is saved, but config.yaml rules it out."""
    return _blocked("mail", _stored(db, "mail"))


def save(db, group: str, value: dict) -> None:
    db.execute("INSERT INTO app_settings (key, value) VALUES (%s, %s::jsonb) "
               "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", (f"connection_{group}", json.dumps(value)))
    db.commit()
    refresh()


def reset(db, group: str) -> None:
    db.execute("DELETE FROM app_settings WHERE key=%s", (f"connection_{group}",))
    db.commit()
    refresh()


def refresh() -> None:
    global _expires
    _expires = 0.0
