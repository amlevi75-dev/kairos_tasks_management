"""
Campaign projects: stages, stage folders and files, status notes, analysis,
and the management portfolio.

  router           /api/campaigns/...
  portfolio_router /api/portfolio/...
  admin_router     /api/admin/campaigns/...   (system admins)

A campaign is an ordinary project with project_type='campaign'. Its tasks use
the normal /api/tasks routes; tasks.stage_id says which stage they are in, and
a database trigger (see database.py) keeps that column valid whoever writes it.
"""
import json
import logging
from datetime import date, datetime
from typing import Literal, Optional

import psycopg2.errors
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from auth_helper import get_current_user
from campaigns import service as svc
from campaigns import storage
from database import _ConnWrapper as DbConn
from database import get_db

log = logging.getLogger("kairos.campaigns")

router = APIRouter(prefix="/campaigns", tags=["campaigns"])
portfolio_router = APIRouter(prefix="/portfolio", tags=["portfolio"])
admin_router = APIRouter(prefix="/admin/campaigns", tags=["campaign-settings"])

StageStatus = Literal["not_started", "active", "on_hold", "done"]
STORAGE_DOWN = "The file storage can't be reached right now"


class StageIn(BaseModel):
    id:         Optional[int] = None
    name:       str = Field(min_length=1, max_length=80)
    lead_id:    Optional[int] = None
    start_date: Optional[date] = None
    due_date:   Optional[date] = None
    status:     StageStatus = "not_started"


class CampaignIn(BaseModel):
    name:          str = Field(min_length=1, max_length=200)
    description:   Optional[str] = None
    color:         str = "#f59e0b"
    start_date:    Optional[date] = None
    end_date:      Optional[date] = None
    create_folder: bool = True
    stages:        list[StageIn] = Field(min_length=1, max_length=30)


class StagesIn(BaseModel):
    stages:  list[StageIn] = Field(min_length=1, max_length=30)
    # {removed stage id: stage id that takes its tasks}
    move_to: dict[int, int] = Field(default_factory=dict)


class StagePatch(BaseModel):
    status: StageStatus


class LinkIn(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    path:  str = Field(min_length=1, max_length=500)


class TemplateIn(BaseModel):
    name:   str = Field(min_length=1, max_length=120)
    stages: list[str] = Field(min_length=1, max_length=30)


class DetailsIn(BaseModel):
    start_date:      Optional[date] = None
    end_date:        Optional[date] = None
    restricted:      bool = False
    health_override: Optional[Literal["at_risk", "late"]] = None


class NoteIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class SettingsIn(BaseModel):
    storage_root: str = Field("", max_length=500)
    share_path:   str = Field("", max_length=500)
    link_roots:   list[str] = Field(default_factory=list, max_length=100)
    max_file_mb:  int = Field(200, ge=1, le=10240)


def _check_stages(db, stages: list[StageIn], project_id: int | None) -> None:
    names = [s.name.strip().lower() for s in stages]
    if any(not n for n in names):
        raise HTTPException(400, "Every stage needs a name")
    if len(set(names)) != len(names):
        raise HTTPException(400, "Two stages have the same name")
    for s in stages:
        if s.start_date and s.due_date and s.start_date > s.due_date:
            raise HTTPException(400, f"{s.name}: the start date is after the end date")
    leads = {s.lead_id for s in stages if s.lead_id}
    if leads and project_id:
        found = {r["user_id"] for r in db.execute(
            "SELECT user_id FROM project_members WHERE project_id=%s AND user_id = ANY(%s)",
            (project_id, list(leads))).fetchall()}
        if leads - found:
            raise HTTPException(400, "A stage lead must be a member of the project")


def _check_dates(start, end) -> None:
    if start and end and start > end:
        raise HTTPException(400, "The start date is after the end date")


def _stage(db, stage_id: int, user_id: int, min_role="light_member", write=False) -> tuple[dict, dict, str]:
    s = db.execute("SELECT * FROM project_stages WHERE id=%s", (stage_id,)).fetchone()
    if not s:
        raise HTTPException(404, "Stage not found")
    p, role = svc.require(db, s["project_id"], user_id, min_role, write=write)
    return dict(s), p, role


# ── Templates (fixed paths, before /{project_id}) ────────────────────────────

@router.get("/templates")
def list_templates(user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    rows = db.execute("SELECT id, name, stages, created_by FROM stage_templates ORDER BY lower(name)").fetchall()
    return [{"id": r["id"], "name": r["name"], "stages": r["stages"],
             "can_delete": bool(user.get("is_admin")) or r["created_by"] == user["user_id"]} for r in rows]


@router.post("/templates")
def create_template(body: TemplateIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    import json
    names = [n.strip() for n in body.stages if n.strip()]
    if not names:
        raise HTTPException(400, "Every stage needs a name")
    try:
        r = db.execute("INSERT INTO stage_templates (name, stages, created_by) VALUES (%s,%s::jsonb,%s) RETURNING id",
                       (body.name.strip(), json.dumps(names), user["user_id"])).fetchone()
        db.commit()
    except psycopg2.errors.UniqueViolation:
        db.rollback()
        raise HTTPException(409, "A template with this name already exists")
    return {"id": r["id"], "name": body.name.strip(), "stages": names, "can_delete": True}


@router.delete("/templates/{template_id}")
def delete_template(template_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    r = db.execute("SELECT created_by FROM stage_templates WHERE id=%s", (template_id,)).fetchone()
    if not r:
        raise HTTPException(404, "Template not found")
    if not user.get("is_admin") and r["created_by"] != user["user_id"]:
        raise HTTPException(403, "Only its creator or an administrator can delete this template")
    db.execute("DELETE FROM stage_templates WHERE id=%s", (template_id,))
    db.commit()
    return {"ok": True}


# ── Create, read, stages ─────────────────────────────────────────────────────

@router.post("")
def create_campaign(body: CampaignIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    _check_dates(body.start_date, body.end_date)
    _check_stages(db, body.stages, None)
    uid = user["user_id"]
    pid = db.execute(
        "INSERT INTO projects (name, description, color, owner_id, project_type, start_date, end_date) "
        "VALUES (%s,%s,%s,%s,'campaign',%s,%s) RETURNING id",
        (body.name.strip(), body.description, body.color, uid, body.start_date, body.end_date)).fetchone()["id"]
    folder = storage.project_folder_name(pid, body.name)
    db.execute("UPDATE projects SET folder_name=%s WHERE id=%s", (folder, pid))
    db.execute("INSERT INTO project_members (project_id, user_id, role) VALUES (%s,%s,'owner')", (pid, uid))
    folders: list[str] = [storage.GENERAL]
    for i, s in enumerate(body.stages):
        name = storage.stage_folder_name(i + 1, s.name, {f.lower() for f in folders})
        folders.append(name)
        # The first stage starts active unless the person chose otherwise.
        status = "active" if i == 0 and s.status == "not_started" else s.status
        db.execute("INSERT INTO project_stages (project_id, name, position, lead_id, start_date, due_date, status, "
                   "folder_name, completed_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s, CASE WHEN %s='done' THEN now() END)",
                   (pid, s.name.strip(), i, uid if s.lead_id == uid else None, s.start_date, s.due_date, status, name, status))
    db.commit()

    warning = None
    if body.create_folder:
        try:
            storage.ensure_folders(svc.storage_root(svc.load_settings(db)), folder, folders)
        except (storage.StorageError, OSError) as e:
            # The project is fine without it: the folder is made on first upload.
            log.error("campaign %s: could not create folder: %s", pid, e)
            warning = "The project was created, but its folder couldn't be. Kairos will try again at the first upload."
    row = db.execute("""SELECT p.*, 'owner' AS role, u.display_name AS owner_name
                        FROM projects p JOIN users u ON u.id=p.owner_id WHERE p.id=%s""", (pid,)).fetchone()
    return {**dict(row), "warning": warning}


@router.get("/{project_id}/stages")
def list_stages(project_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    """Id and name only, for the task form. Empty for a standard project."""
    svc.require(db, project_id, user["user_id"], campaign=False)
    return [dict(r) for r in db.execute(
        "SELECT id, name, status FROM project_stages WHERE project_id=%s ORDER BY position, id", (project_id,)).fetchall()]


@router.get("/{project_id}")
def get_campaign(project_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, role = svc.require(db, project_id, user["user_id"])
    light = role == "light_member"
    stages = svc.stages_with_counts(db, [project_id], user["user_id"] if light else None)[project_id]
    if light:
        stages = [s for s in stages if s["total"]]
    links = db.execute("""SELECT l.id, l.stage_id, l.label, l.path FROM stage_links l
                          JOIN project_stages s ON s.id=l.stage_id WHERE s.project_id=%s ORDER BY l.id""",
                       (project_id,)).fetchall()
    cfg = svc.load_settings(db)
    for s in stages:
        s["links"] = [dict(l) for l in links if l["stage_id"] == s["id"]]
    note = svc.latest_updates(db, [project_id]).get(project_id)
    overdue = sum(s["overdue"] for s in stages)
    total, done = sum(s["total"] for s in stages), sum(s["done"] for s in stages)
    return {
        "id": project_id, "role": role, "start_date": p["start_date"], "end_date": p["end_date"],
        "restricted": p["restricted"], "health_override": p["health_override"],
        "stages": stages, "total": total, "done": done, "overdue": overdue,
        # A light member sees only their own tasks, so a verdict on the whole
        # project worked out from those would be wrong.
        "health": None if light else svc.health(p, stages, overdue, total - done, note and note["created_at"]),
        "update": None if light else note,
        "max_file_mb": cfg["max_file_mb"],
    }


@router.put("/{project_id}/stages")
def save_stages(project_id: int, body: StagesIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    """Save the whole ordered list: add, rename, reorder, remove."""
    svc.require(db, project_id, user["user_id"], "owner", write=True)
    _check_stages(db, body.stages, project_id)
    old = {r["id"]: r for r in db.execute(
        "SELECT * FROM project_stages WHERE project_id=%s ORDER BY id FOR UPDATE", (project_id,)).fetchall()}
    keep = [s.id for s in body.stages if s.id]
    if any(i not in old for i in keep) or len(set(keep)) != len(keep):
        raise HTTPException(409, "The stages were changed by someone else. Reload the page and try again.")

    taken = {r["folder_name"].lower() for r in old.values()} | {storage.GENERAL.lower()}
    number = max([int(r["folder_name"][:2]) for r in old.values() if r["folder_name"][:2].isdigit()], default=0)
    for i, s in enumerate(body.stages):
        if s.id:
            db.execute("""UPDATE project_stages SET name=%s, position=%s, lead_id=%s, start_date=%s, due_date=%s,
                              completed_at = CASE WHEN %s<>'done' THEN NULL WHEN status='done' THEN completed_at ELSE now() END,
                              status=%s WHERE id=%s""",
                       (s.name.strip(), i, s.lead_id, s.start_date, s.due_date, s.status, s.status, s.id))
        else:
            number += 1
            folder = storage.stage_folder_name(number, s.name, taken)
            taken.add(folder.lower())
            db.execute("INSERT INTO project_stages (project_id, name, position, lead_id, start_date, due_date, status, folder_name, "
                       "completed_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s, CASE WHEN %s='done' THEN now() END)",
                       (project_id, s.name.strip(), i, s.lead_id, s.start_date, s.due_date, s.status, folder, s.status))

    for sid in set(old) - set(keep):
        # Trashed tasks count too: they must have somewhere to be restored to.
        n = db.execute("SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL) AS live, COUNT(*) AS every "
                       "FROM tasks WHERE stage_id=%s", (sid,)).fetchone()
        target = body.move_to.get(sid)
        if n["live"] and target not in keep:
            raise HTTPException(400, f'Choose where to move the {n["live"]} tasks in "{old[sid]["name"]}"')
        if n["every"]:
            db.execute("UPDATE tasks SET stage_id=%s WHERE stage_id=%s AND parent_task_id IS NULL",
                       (target if target in keep else None, sid))
        db.execute("DELETE FROM project_stages WHERE id=%s", (sid,))
    db.commit()
    return {"ok": True}


@router.patch("/stages/{stage_id}")
def set_stage_status(stage_id: int, body: StagePatch, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    s, _, _ = _stage(db, stage_id, user["user_id"], "owner", write=True)
    db.execute("""UPDATE project_stages SET status=%s,
                      completed_at = CASE WHEN %s<>'done' THEN NULL WHEN status='done' THEN completed_at ELSE now() END
                  WHERE id=%s""", (body.status, body.status, stage_id))
    db.commit()
    open_tasks = db.execute("SELECT COUNT(*) AS n FROM tasks WHERE stage_id=%s AND status<>'done' AND deleted_at IS NULL",
                            (stage_id,)).fetchone()["n"]
    return {"ok": True, "open_tasks": open_tasks}


# ── Links to network folders ─────────────────────────────────────────────────

@router.post("/stages/{stage_id}/links")
def add_link(stage_id: int, body: LinkIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    _stage(db, stage_id, user["user_id"], "owner", write=True)
    path = svc.clean_unc(body.path)
    svc.check_link_allowed(svc.load_settings(db), path)
    r = db.execute("INSERT INTO stage_links (stage_id, label, path, created_by) VALUES (%s,%s,%s,%s) RETURNING id, stage_id, label, path",
                   (stage_id, body.label.strip(), path, user["user_id"])).fetchone()
    db.commit()
    return dict(r)


@router.delete("/links/{link_id}")
def delete_link(link_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    r = db.execute("SELECT stage_id FROM stage_links WHERE id=%s", (link_id,)).fetchone()
    if not r:
        raise HTTPException(404, "Link not found")
    _stage(db, r["stage_id"], user["user_id"], "owner", write=True)
    db.execute("DELETE FROM stage_links WHERE id=%s", (link_id,))
    db.commit()
    return {"ok": True}


# ── Files ────────────────────────────────────────────────────────────────────

@router.get("/{project_id}/files")
def list_files(project_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, role = svc.require(db, project_id, user["user_id"], "viewer")
    cfg = svc.load_settings(db)
    try:
        disk = storage.list_folders(svc.storage_root(cfg), p["folder_name"])
    except (storage.StorageError, OSError) as e:
        log.error("campaign %s: storage unreachable: %s", project_id, e)
        raise HTTPException(503, STORAGE_DOWN)
    known = {(r["folder"], r["filename"]): r for r in db.execute("""
        SELECT f.folder, f.filename, f.uploaded_by, u.display_name AS uploader
        FROM project_files f LEFT JOIN users u ON u.id=f.uploaded_by WHERE f.project_id=%s""", (project_id,)).fetchall()}

    def files(folder):
        out = []
        for f in disk.pop(folder, []):
            k = known.get((folder, f["name"]))
            out.append({"name": f["name"], "size": f["size"], "modified": datetime.fromtimestamp(f["modified"]),
                        "uploader": k and k["uploader"],
                        "can_delete": not p["archived"] and (role == "owner" or (role == "member" and bool(k) and k["uploaded_by"] == user["user_id"]))})
        return out

    def entry(folder, name, stage_id=None, removed=False):
        return {"folder": folder, "name": name, "stage_id": stage_id, "removed": removed, "files": files(folder),
                "explorer_path": svc.explorer_path(cfg, p["folder_name"], folder)}

    out = [entry(storage.GENERAL, None)]
    for s in db.execute("SELECT id, name, folder_name FROM project_stages WHERE project_id=%s ORDER BY position, id", (project_id,)).fetchall():
        out.append(entry(s["folder_name"], s["name"], s["id"]))
    # Folders that belong to no stage any more, or that someone made by hand.
    for folder in [f for f, items in disk.items() if items]:
        out.append(entry(folder, folder, removed=True))
    return {"folders": out, "max_file_mb": cfg["max_file_mb"], "can_upload": role in ("owner", "member") and not p["archived"]}


def _known_folder(db, project_id: int, folder: str) -> bool:
    return folder == storage.GENERAL or bool(db.execute(
        "SELECT 1 FROM project_stages WHERE project_id=%s AND folder_name=%s", (project_id, folder)).fetchone())


@router.post("/{project_id}/files")
def upload_file(project_id: int, folder: str, file: UploadFile = File(...),
                user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, _ = svc.require(db, project_id, user["user_id"], "member", write=True)
    if not _known_folder(db, project_id, folder):
        raise HTTPException(404, "Folder not found")
    cfg = svc.load_settings(db)
    try:
        name, size = storage.save(svc.storage_root(cfg), p["folder_name"], folder, file.filename,
                                  file.file, cfg["max_file_mb"] * 1024 * 1024)
    except storage.TooLarge:
        raise HTTPException(413, f"File too large (max {cfg['max_file_mb']} MB)")
    except (storage.StorageError, OSError) as e:
        log.error("campaign %s: upload failed: %s", project_id, e)
        raise HTTPException(503, STORAGE_DOWN)
    db.execute("""INSERT INTO project_files (project_id, folder, filename, size, uploaded_by) VALUES (%s,%s,%s,%s,%s)
                  ON CONFLICT (project_id, folder, filename) DO UPDATE
                  SET size=EXCLUDED.size, uploaded_by=EXCLUDED.uploaded_by, created_at=now()""",
               (project_id, folder, name, size, user["user_id"]))
    db.commit()
    return {"name": name, "size": size}


def _find(p, cfg, folder, name):
    try:
        path = storage.file_path(svc.storage_root(cfg), p["folder_name"], folder, name)
    except (storage.StorageError, OSError):
        raise HTTPException(503, STORAGE_DOWN)
    if not path:
        raise HTTPException(404, "File not found")
    return path


@router.get("/{project_id}/files/download")
def download_file(project_id: int, folder: str, name: str, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, _ = svc.require(db, project_id, user["user_id"], "viewer")
    return FileResponse(str(_find(p, svc.load_settings(db), folder, name)), filename=name,
                        media_type="application/octet-stream")


@router.delete("/{project_id}/files")
def delete_file(project_id: int, folder: str, name: str, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, role = svc.require(db, project_id, user["user_id"], "member", write=True)
    mine = db.execute("SELECT 1 FROM project_files WHERE project_id=%s AND folder=%s AND filename=%s AND uploaded_by=%s",
                      (project_id, folder, name, user["user_id"])).fetchone()
    if role != "owner" and not mine:
        raise HTTPException(403, "Only the project owner or the person who uploaded a file can delete it")
    path = _find(p, svc.load_settings(db), folder, name)
    try:
        path.unlink()
    except OSError as e:
        log.error("campaign %s: delete failed: %s", project_id, e)
        raise HTTPException(409, "The file couldn't be deleted. Someone may have it open.")
    db.execute("DELETE FROM project_files WHERE project_id=%s AND folder=%s AND filename=%s", (project_id, folder, name))
    db.commit()
    return {"ok": True}


# ── Status for management (any project type) ─────────────────────────────────

@router.get("/{project_id}/details")
def get_details(project_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    p, _ = svc.require(db, project_id, user["user_id"], "owner", campaign=False)
    return {k: p[k] for k in ("start_date", "end_date", "restricted", "health_override")}


@router.put("/{project_id}/details")
def save_details(project_id: int, body: DetailsIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    svc.require(db, project_id, user["user_id"], "owner", write=True, campaign=False)
    _check_dates(body.start_date, body.end_date)
    db.execute("UPDATE projects SET start_date=%s, end_date=%s, restricted=%s, health_override=%s WHERE id=%s",
               (body.start_date, body.end_date, body.restricted, body.health_override, project_id))
    db.commit()
    return {"ok": True}


@router.post("/{project_id}/updates")
def add_update(project_id: int, body: NoteIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    svc.require(db, project_id, user["user_id"], "owner", write=True, campaign=False)
    if not body.body.strip():
        raise HTTPException(400, "Write a short note first")
    db.execute("INSERT INTO project_updates (project_id, author_id, body) VALUES (%s,%s,%s)",
               (project_id, user["user_id"], body.body.strip()))
    db.commit()
    return svc.latest_updates(db, [project_id])[project_id]


# ── Analysis ─────────────────────────────────────────────────────────────────

@router.get("/{project_id}/analysis")
def analysis(project_id: int, stage_id: Optional[int] = None, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    svc.require(db, project_id, user["user_id"], "viewer")
    stages = svc.stages_with_counts(db, [project_id])[project_id]
    where, params = "", []
    if stage_id:
        stages = [s for s in stages if s["id"] == stage_id]
        where, params = " AND t.stage_id=%s", [stage_id]
    people = db.execute(f"""
        SELECT t.assignee_id, u.display_name AS name, COUNT(*) AS open,
               COUNT(*) FILTER (WHERE left(t.due_date,10) < %s) AS overdue
        FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id
        WHERE t.project_id=%s AND t.deleted_at IS NULL AND t.status<>'done'{where}
        GROUP BY 1,2 ORDER BY 3 DESC, 2""", [date.today().isoformat(), project_id, *params]).fetchall()
    for s in stages:
        end = s["completed_at"].date() if s["completed_at"] else None
        # Days past the planned end: finished stages compare with the real
        # end, unfinished ones with today (negative = time left).
        s["days_over"] = ((end or date.today()) - s["due_date"]).days if s["due_date"] else None
    return {"stages": stages, "people": [dict(r) for r in people]}


# ── Portfolio ────────────────────────────────────────────────────────────────

@portfolio_router.get("/access")
def portfolio_access(user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    owns = db.execute("""SELECT 1 FROM project_members m JOIN projects p ON p.id=m.project_id
                         WHERE m.user_id=%s AND m.role='owner' AND p.archived=0 LIMIT 1""", (user["user_id"],)).fetchone()
    ex = svc.is_executive(db, user["user_id"])
    return {"allowed": ex or bool(owns), "executive": ex}


@portfolio_router.get("")
def portfolio(user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    """
    Executives see the projects an administrator picked for them, unless the
    owner has restricted one; owners see their own. Stages, counts and status
    notes only: no task titles and no files. Archived projects are included
    and marked "completed", so the page can keep them apart.
    """
    uid, ex = user["user_id"], svc.is_executive(db, user["user_id"])
    projects = [dict(r) for r in db.execute("""
        SELECT p.*, u.display_name AS owner_name, m.role AS my_role
        FROM projects p JOIN users u ON u.id=p.owner_id
        LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=%s
        LEFT JOIN portfolio_projects pp ON pp.project_id=p.id AND pp.user_id=%s
        WHERE COALESCE(m.role,'')='owner' OR (%s AND pp.user_id IS NOT NULL AND NOT p.restricted)
        ORDER BY lower(p.name), p.id""", (uid, uid, ex)).fetchall()]
    if not projects:
        if not ex:
            raise HTTPException(403, "Requires owner role")
        return {"executive": ex, "projects": []}
    ids = [p["id"] for p in projects]
    counts = {r["project_id"]: r for r in db.execute("""
        SELECT project_id, COUNT(*) AS total, COUNT(*) FILTER (WHERE status='done') AS done,
               COUNT(*) FILTER (WHERE status<>'done' AND left(due_date,10) < %s) AS overdue
        FROM tasks WHERE project_id = ANY(%s) AND deleted_at IS NULL GROUP BY 1""",
        (date.today().isoformat(), ids)).fetchall()}
    stages, notes = svc.stages_with_counts(db, ids), svc.latest_updates(db, ids)
    out = []
    for p in projects:
        c = counts.get(p["id"]) or {"total": 0, "done": 0, "overdue": 0}
        note = notes.get(p["id"])
        closed = bool(p["archived"])
        # A closed project can't still be late.
        state = ({"status": "done", "reasons": [], "marked_by_owner": False} if closed else
                 svc.health(p, stages[p["id"]], c["overdue"], c["total"] - c["done"], note and note["created_at"]))
        out.append({
            "closed": closed, "completed": state["status"] == "done",
            "id": p["id"], "name": p["name"], "color": p["color"], "type": p["project_type"], "owner": p["owner_name"],
            "start_date": p["start_date"], "end_date": p["end_date"], "restricted": p["restricted"],
            "can_open": p["my_role"] is not None, "can_edit": p["my_role"] == "owner" and not closed,
            "total": c["total"], "done": c["done"], "overdue": c["overdue"],
            "health": state,
            "update": note,
            "stages": [{k: s[k] for k in ("id", "name", "status", "start_date", "due_date", "total", "done", "overdue")}
                       for s in stages[p["id"]]],
        })
    out.sort(key=lambda p: -svc.SEVERITY[p["health"]["status"]])
    return {"executive": ex, "projects": out}


# ── Administration ───────────────────────────────────────────────────────────

def _admin(user=Depends(get_current_user)):
    if not user.get("is_admin"):
        raise HTTPException(403, "Admin access required")
    return user


@admin_router.get("/settings")
def read_settings(user=Depends(_admin), db: DbConn = Depends(get_db)):
    cfg = svc.load_settings(db)
    executives = db.execute("""
        SELECT u.id, u.display_name, u.username,
               ARRAY(SELECT pp.project_id FROM portfolio_projects pp WHERE pp.user_id=u.id ORDER BY 1) AS project_ids
        FROM users u WHERE u.is_executive ORDER BY u.display_name""").fetchall()
    return {**cfg, "default_root": svc.default_root(), "executives": [dict(r) for r in executives]}


@admin_router.put("/settings")
def write_settings(body: SettingsIn, user=Depends(_admin), db: DbConn = Depends(get_db)):
    """The storage folder is tested with a real write before it is saved."""
    root = body.storage_root.strip()
    if root:
        import uuid
        from pathlib import Path
        probe = Path(root) / f".kairos-{uuid.uuid4().hex}"
        try:
            probe.write_bytes(b"ok")
            probe.unlink()
        except (OSError, ValueError) as e:
            raise HTTPException(400, f"Kairos can't write to this folder: {getattr(e, 'strerror', None) or e}")
    share = body.share_path.strip()
    if share:
        try:
            share = svc.clean_unc(share)
        except HTTPException:
            raise HTTPException(400, "The Explorer path must look like \\\\server\\share, or be left empty")
    value = {"storage_root": root, "share_path": share,
             "link_roots": sorted({svc.clean_unc(r) for r in body.link_roots if r.strip()}, key=str.lower),
             "max_file_mb": body.max_file_mb}
    svc.save_settings(db, value)
    db.commit()
    return value


@admin_router.get("/users")
def search_users(q: str = "", user=Depends(_admin), db: DbConn = Depends(get_db)):
    like = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    return [dict(r) for r in db.execute(
        "SELECT id, display_name, username FROM users WHERE is_active=1 AND NOT is_executive "
        "AND (display_name ILIKE %s OR username ILIKE %s) ORDER BY display_name LIMIT 20", (like, like)).fetchall()]


@admin_router.get("/projects")
def pickable_projects(user=Depends(_admin), db: DbConn = Depends(get_db)):
    """Every project, for choosing what an executive sees."""
    return [{**dict(r), "archived": bool(r["archived"])} for r in db.execute("""
        SELECT p.id, p.name, p.project_type AS type, p.archived, p.restricted, u.display_name AS owner
        FROM projects p JOIN users u ON u.id=p.owner_id ORDER BY p.archived, lower(p.name), p.id""").fetchall()]


class PortfolioIn(BaseModel):
    project_ids: list[int] = Field(max_length=5000)


@admin_router.put("/executives/{user_id}/projects")
def set_portfolio(user_id: int, body: PortfolioIn, user=Depends(_admin), db: DbConn = Depends(get_db)):
    if not svc.is_executive(db, user_id):
        raise HTTPException(404, "This person is not an executive")
    ids = sorted(set(body.project_ids))
    db.execute("DELETE FROM portfolio_projects WHERE user_id=%s", (user_id,))
    db.execute("INSERT INTO portfolio_projects (user_id, project_id) SELECT %s, id FROM projects WHERE id = ANY(%s)", (user_id, ids))
    db.commit()
    log.info("user %s set the portfolio of user %s to %s", user["user_id"], user_id, ids)
    return {"project_ids": ids}


@admin_router.put("/executives/{user_id}")
def add_executive(user_id: int, user=Depends(_admin), db: DbConn = Depends(get_db)):
    db.execute("UPDATE users SET is_executive=true WHERE id=%s", (user_id,))
    db.commit()
    log.info("user %s made user %s an executive", user["user_id"], user_id)
    return {"ok": True}


@admin_router.delete("/executives/{user_id}")
def remove_executive(user_id: int, user=Depends(_admin), db: DbConn = Depends(get_db)):
    db.execute("UPDATE users SET is_executive=false WHERE id=%s", (user_id,))
    db.execute("DELETE FROM portfolio_projects WHERE user_id=%s", (user_id,))
    db.commit()
    log.info("user %s removed user %s from executives", user["user_id"], user_id)
    return {"ok": True}
