"""Shared pieces: settings, access, and working out a project's health."""
import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path

from fastapi import HTTPException

from config import settings

NOTE_STALE_DAYS = 14
SEVERITY = {"done": 0, "on_track": 0, "at_risk": 1, "late": 2}
ROLES = ["light_member", "viewer", "member", "owner"]

DEFAULTS = {
    "storage_root": "",     # path as THIS SERVER sees it; "" = a folder beside the attachments
    "share_path": "",       # the same folder as people see it in Explorer, when different
    "link_roots": [],       # network shares that stages may link to
    "max_file_mb": 200,
}


def load_settings(db) -> dict:
    row = db.execute("SELECT value FROM app_settings WHERE key='campaigns'").fetchone()
    return {**DEFAULTS, **((row or {}).get("value") or {})}


def save_settings(db, value: dict) -> None:
    db.execute("INSERT INTO app_settings (key, value) VALUES ('campaigns', %s::jsonb) "
               "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", (json.dumps(value),))


def default_root() -> str:
    return str(Path(settings.UPLOAD_DIR) / "projects")


def storage_root(cfg: dict) -> str:
    """Where project files go. Creates the default folder when needed, so call
    it only to use the storage; it raises OSError when that isn't possible."""
    if cfg["storage_root"]:
        return cfg["storage_root"]
    root = default_root()
    Path(root).mkdir(parents=True, exist_ok=True)
    return root


def explorer_path(cfg: dict, *parts: str) -> str | None:
    """The \\\\server\\share path of a project folder, or None when the
    storage isn't on a share people can open."""
    base = cfg["share_path"] or (cfg["storage_root"] if cfg["storage_root"].startswith("\\\\") else "")
    return "\\".join([base.rstrip("\\"), *parts]) if base else None


_UNC = re.compile(r'^\\\\[^\\/:*?"<>|\x00-\x1f]+(\\[^\\/:*?"<>|\x00-\x1f]+)+$')


def clean_unc(path: str) -> str:
    """Normalise a \\\\server\\share\\folder path, or raise 400."""
    p = (path or "").strip().strip('"').replace("/", "\\").rstrip("\\")
    if not _UNC.match(p) or any(part.strip() in (".", "..") for part in p.split("\\")):
        raise HTTPException(400, "Enter a network path such as \\\\server\\share\\folder")
    return p


def check_link_allowed(cfg: dict, path: str) -> None:
    # Opening a link makes Windows sign in to that server, so a link to an
    # unknown one could hand out the person's credentials.
    low = path.lower()
    for root in cfg["link_roots"]:
        r = root.lower()
        if low == r or low.startswith(r + "\\"):
            return
    raise HTTPException(400, "This network share isn't approved. Ask an administrator to add it in Campaign settings.")


def role_in(db, project_id: int, user_id: int) -> str | None:
    row = db.execute("SELECT role FROM project_members WHERE project_id=%s AND user_id=%s",
                     (project_id, user_id)).fetchone()
    return row["role"] if row else None


def require(db, project_id: int, user_id: int, min_role: str = "light_member", *, write: bool = False,
            campaign: bool = True) -> tuple[dict, str]:
    """(project, role), or 403/404."""
    role = role_in(db, project_id, user_id)
    if not role:
        raise HTTPException(403, "No access to project")
    if ROLES.index(role) < ROLES.index(min_role):
        raise HTTPException(403, f"Requires {min_role} role")
    p = db.execute("SELECT * FROM projects WHERE id=%s", (project_id,)).fetchone()
    if campaign and p["project_type"] != "campaign":
        raise HTTPException(400, "This is not a campaign project")
    if write and p["archived"]:
        raise HTTPException(403, "Project is archived. Unarchive it to make changes.")
    return dict(p), role


def is_executive(db, user_id: int) -> bool:
    row = db.execute("SELECT is_executive FROM users WHERE id=%s", (user_id,)).fetchone()
    return bool(row and row["is_executive"])


# Only tasks a light member is assigned to or collaborates on.
OWN_TASKS_SQL = """ AND (t.assignee_id = %s OR EXISTS (
    SELECT 1 FROM task_collaborators tc WHERE tc.task_id = t.id AND tc.user_id = %s))"""


def stages_with_counts(db, project_ids: list[int], own_user_id: int | None = None) -> dict[int, list[dict]]:
    own, params = ("", []) if own_user_id is None else (OWN_TASKS_SQL, [own_user_id, own_user_id])
    rows = db.execute(f"""
        SELECT s.id, s.project_id, s.name, s.position, s.lead_id, u.display_name AS lead_name,
               s.start_date, s.due_date, s.status, s.completed_at, s.folder_name,
               COUNT(t.id) AS total,
               COUNT(t.id) FILTER (WHERE t.status='new') AS new,
               COUNT(t.id) FILTER (WHERE t.status='open') AS open,
               COUNT(t.id) FILTER (WHERE t.status='in_progress') AS in_progress,
               COUNT(t.id) FILTER (WHERE t.status='done') AS done,
               COUNT(t.id) FILTER (WHERE t.status<>'done' AND left(t.due_date,10) < %s) AS overdue
        FROM project_stages s
        LEFT JOIN users u ON u.id = s.lead_id
        LEFT JOIN tasks t ON t.stage_id = s.id AND t.deleted_at IS NULL{own}
        WHERE s.project_id = ANY(%s)
        GROUP BY s.id, u.display_name
        ORDER BY s.project_id, s.position, s.id
    """, [date.today().isoformat(), *params, project_ids]).fetchall()
    out: dict[int, list[dict]] = {i: [] for i in project_ids}
    for r in rows:
        out[r["project_id"]].append(dict(r))
    return out


def health(project: dict, stages: list[dict], overdue: int, open_tasks: int, last_note: datetime | None) -> dict:
    """
    {"status", "reasons", "marked_by_owner"}. Worked out from dates; the owner
    can only make it worse, never hide a late project.
    """
    today = date.today()
    campaign = project["project_type"] == "campaign"
    if campaign and stages and all(s["status"] == "done" for s in stages) and not open_tasks:
        return {"status": "done", "reasons": [], "marked_by_owner": False}

    late, risk = [], []
    if project["end_date"] and project["end_date"] < today:
        late.append({"code": "project_end"})
    for s in stages:
        if s["status"] in ("active", "not_started") and s["due_date"] and s["due_date"] < today:
            late.append({"code": "stage_end", "stage": s["name"]})
    if overdue:
        risk.append({"code": "overdue", "n": overdue})
    if campaign:
        since = last_note or project["created_at"]
        if since and since < datetime.now() - timedelta(days=NOTE_STALE_DAYS):
            risk.append({"code": "no_note", "n": NOTE_STALE_DAYS})

    status = "late" if late else "at_risk" if risk else "on_track"
    marked = project["health_override"]
    if marked and SEVERITY[marked] > SEVERITY[status]:
        return {"status": marked, "reasons": late + risk, "marked_by_owner": True}
    return {"status": status, "reasons": late + risk, "marked_by_owner": False}


def latest_updates(db, project_ids: list[int]) -> dict[int, dict]:
    rows = db.execute("""
        SELECT DISTINCT ON (pu.project_id) pu.project_id, pu.id, pu.body, pu.created_at, u.display_name AS author
        FROM project_updates pu LEFT JOIN users u ON u.id = pu.author_id
        WHERE pu.project_id = ANY(%s) ORDER BY pu.project_id, pu.created_at DESC, pu.id DESC
    """, (project_ids,)).fetchall()
    return {r["project_id"]: dict(r) for r in rows}
