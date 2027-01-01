"""
Talks to the Ollama server. Every answer is JSON in a shape we ask for.

The model only ever gets text and gives text back. It has no tools, so nothing
written in a comment or a pasted email can make it change anything in Kairos.
"""
import json
import logging
import threading
import time

import httpx

log = logging.getLogger("kairos.ai")

CONNECT_SECONDS = 4
# Requests from Kairos that may wait for the model at the same time. Ollama
# queues the rest itself; this keeps a slow model from using up our threads.
_slots = threading.BoundedSemaphore(4)


class AIError(Exception):
    """Shown to the user as is, so it must be one of the texts in i18n.he.js.
    `reason` is the server's own words, for the administrator."""
    def __init__(self, text: str, reason: str = ""):
        super().__init__(text)
        self.reason = reason


def _http(cfg: dict, timeout: float) -> httpx.Client:
    # trust_env=False: an internal server is never reached through a web proxy.
    return httpx.Client(base_url=cfg["url"].rstrip("/"), timeout=httpx.Timeout(timeout, connect=CONNECT_SECONDS), trust_env=False)


def models(cfg: dict) -> list[str]:
    """The models on the server. Ollama's cloud models are left out: they would
    send task content to the internet."""
    with _http(cfg, 8) as http:
        found = http.get("/api/tags").raise_for_status().json().get("models") or []
    return sorted(m["name"] for m in found if not m.get("remote_host") and not m.get("remote_model"))


def same_model(a: str, b: str) -> bool:
    full = [n if ":" in n.rsplit("/", 1)[-1] else f"{n}:latest" for n in (a, b)]
    return full[0] == full[1]


def reach(cfg: dict) -> dict:
    if not cfg["enabled"] or not cfg["url"]:
        return {"state": "off"}
    start = time.monotonic()
    try:
        names = models(cfg)
    except Exception as e:
        return {"state": "down", "detail": _reason(e)}
    if not any(same_model(n, cfg["model"]) for n in names):
        return {"state": "down", "detail": f"model {cfg['model']} is not on the server"}
    return {"state": "ok", "ms": round((time.monotonic() - start) * 1000)}


def _reason(e: Exception) -> str:
    if isinstance(e, httpx.HTTPStatusError):
        try:
            return f"HTTP {e.response.status_code}: {e.response.json()['error']}"[:300]
        except Exception:
            return f"HTTP {e.response.status_code}"
    return (str(e) or type(e).__name__)[:300]


def ask(cfg: dict, system: str, text: str, schema: dict, max_tokens: int) -> dict:
    """One question, one JSON answer. Call it without holding a database connection."""
    if not _slots.acquire(timeout=5):
        raise AIError("The AI is busy. Try again in a minute.")
    start = time.monotonic()
    try:
        with _http(cfg, cfg["timeout"]) as http:
            r = http.post("/api/chat", json={
                "model": cfg["model"], "stream": False, "format": schema,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": text}],
                "think": False,      # reasoning models answer much faster without it
                "truncate": False,   # refuse a text that is too long; the default silently drops part of it
                "options": {"temperature": 0.2, "num_ctx": cfg["context"], "num_predict": max_tokens},
            }).raise_for_status().json()
    except httpx.TimeoutException:
        log.warning("the model gave no answer within %s seconds", cfg["timeout"])
        raise AIError("The AI took too long to answer. Try again.")
    except httpx.HTTPStatusError as e:
        reason = _reason(e)
        log.warning("Ollama refused the request: %s", reason)
        if "context" in reason or "too long" in reason or "exceed" in reason:
            raise AIError("This text is too long for the AI. Use a shorter part.", reason)
        if "expected" in reason and "format" in reason:  # newer Ollama versions check the answer themselves
            raise AIError("The AI gave an unusable answer. Try again.", reason)
        raise AIError("The AI could not answer. Ask your administrator to check the System page.", reason)
    except (httpx.HTTPError, ValueError) as e:
        log.warning("Ollama can't be used: %s", _reason(e))
        raise AIError("The AI server can't be reached right now.", _reason(e))
    finally:
        _slots.release()

    log.info("answer from %s in %.1fs (%s tokens in, %s out)", cfg["model"], time.monotonic() - start, r.get("prompt_eval_count"), r.get("eval_count"))
    if r.get("done_reason") == "length":
        raise AIError("The answer was cut off. Use a shorter text.")
    try:
        answer = json.loads((r.get("message") or {}).get("content") or "")
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        log.warning("the answer was not in the requested form")
        raise AIError("The AI gave an unusable answer. Try again.")
    return answer
