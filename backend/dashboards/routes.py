"""
Cross-project dashboards for project owners.

Mounted under /api/dashboards. Everything here is scoped to projects where the
caller's role is 'owner', checked against project_members on every request. A
saved dashboard stores project ids only as a preference: if its owner later
loses a project, that project silently drops out of the results. Being a
system admin grants nothing extra.
"""
import json
from datetime import date, timedelta
from typing import Literal, Optional

import psycopg2.errors
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth_helper import get_current_user
from database import _ConnWrapper as DbConn
from database import get_db

router = APIRouter(prefix="/dashboards", tags=["dashboards"])

# Rows returned to the browser. Totals are always computed over every match.
MAX_ROWS = 1000

Status = Literal["new", "open", "in_progress", "done"]


class DashboardConfig(BaseModel):
    # Empty list = no restriction. For project_ids that means "every project I
    # own", including ones created after the dashboard was saved.
    project_ids:      list[int] = Field(default_factory=list, max_length=500)
    statuses:         list[Status] = Field(default_factory=list)
    categories:       list[str] = Field(default_factory=list, max_length=500)   # by name; "" = uncategorized
    stages:           list[str] = Field(default_factory=list, max_length=500)   # by name; "" = no stage
    assignee_ids:     list[int] = Field(default_factory=list, max_length=500)   # 0 = unassigned
    # Rolling presets are resolved to dates by the browser at view time, so a
    # saved "last 30 days" keeps moving.
    done_preset:      Literal["", "7d", "30d", "month", "last_month", "custom"] = ""
    done_from:        Optional[date] = None
    done_to:          Optional[date] = None
    include_subtasks: bool = True
    group_by:         Literal["project", "stage", "category", "status", "assignee"] = "project"
    charts:           list[Literal["project", "stage", "category", "status", "assignee"]] = Field(
        default_factory=lambda: ["project", "category", "assignee"])


class DashboardIn(BaseModel):
    name:   str = Field(min_length=1, max_length=120)
    config: DashboardConfig


def _owned_projects(db, user_id: int) -> list[dict]:
    rows = db.execute("""
        SELECT p.id, p.name, p.color
        FROM projects p
        JOIN project_members pm ON pm.project_id = p.id
        WHERE pm.user_id = %s AND pm.role = 'owner' AND p.archived = 0
        ORDER BY lower(p.name), p.id
    """, (user_id,)).fetchall()
    return [dict(r) for r in rows]


def _require_owned(db, user_id: int) -> list[dict]:
    owned = _owned_projects(db, user_id)
    if not owned:
        raise HTTPException(status_code=403, detail="Requires owner role")
    return owned


@router.get("/options")
def dashboard_options(user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    """What the filters can offer, drawn only from the caller's own projects."""
    projects = _owned_projects(db, user["user_id"])
    ids = [p["id"] for p in projects]
    if not ids:
        return {"projects": [], "categories": [], "stages": [], "assignees": []}
    # Categories belong to one project each, so the same name in two projects
    # is two rows. Across projects they are treated as one category.
    categories = db.execute("""
        SELECT min(btrim(name)) AS name
        FROM project_categories WHERE project_id = ANY(%s)
        GROUP BY lower(btrim(name)) ORDER BY 1
    """, (ids,)).fetchall()
    stages = db.execute("""
        SELECT min(btrim(name)) AS name FROM project_stages WHERE project_id = ANY(%s)
        GROUP BY lower(btrim(name)) ORDER BY min(position), 1
    """, (ids,)).fetchall()
    assignees = db.execute("""
        SELECT u.id, u.display_name
        FROM users u
        WHERE u.id IN (SELECT user_id FROM project_members WHERE project_id = ANY(%s))
           OR u.id IN (SELECT assignee_id FROM tasks
                       WHERE project_id = ANY(%s) AND deleted_at IS NULL)
        ORDER BY u.display_name
    """, (ids, ids)).fetchall()
    return {
        "projects": projects,
        "categories": [c["name"] for c in categories],
        "stages": [s["name"] for s in stages],
        "assignees": [dict(a) for a in assignees],
    }


@router.post("/query")
def run_dashboard(cfg: DashboardConfig, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    owned = {p["id"] for p in _require_owned(db, user["user_id"])}
    ids = [i for i in cfg.project_ids if i in owned] if cfg.project_ids else list(owned)
    if cfg.done_from and cfg.done_to and cfg.done_from > cfg.done_to:
        raise HTTPException(status_code=400, detail="The start date is after the end date")

    where, params = ["t.project_id = ANY(%s)", "t.deleted_at IS NULL"], [ids]
    if not cfg.include_subtasks:
        where.append("t.parent_task_id IS NULL")
    if cfg.done_from or cfg.done_to:
        # A completion range only makes sense for finished tasks, so it
        # replaces the status filter instead of combining with it.
        where.append("t.status = 'done'")
        if cfg.done_from:
            where.append("t.completed_at >= %s")
            params.append(cfg.done_from)
        if cfg.done_to:
            where.append("t.completed_at < %s")          # inclusive end day
            params.append(cfg.done_to + timedelta(days=1))
    elif cfg.statuses:
        where.append("t.status = ANY(%s)")
        params.append(list(cfg.statuses))
    if cfg.categories:
        where.append("lower(btrim(COALESCE(cat.name, pcat.name, ''))) = ANY(%s)")
        params.append([c.strip().lower() for c in cfg.categories])
    if cfg.stages:
        where.append("lower(btrim(COALESCE(st.name, ''))) = ANY(%s)")
        params.append([s.strip().lower() for s in cfg.stages])
    if cfg.assignee_ids:
        where.append("COALESCE(t.assignee_id, 0) = ANY(%s)")
        params.append(cfg.assignee_ids)

    # A subtask without a category of its own counts under its parent's.
    rows = db.execute(f"""
        SELECT t.id, t.title, t.status, t.priority, t.project_id, t.parent_task_id,
               t.assignee_id, t.due_date, t.completed_at,
               p.name AS project_name, p.color AS project_color,
               a.display_name AS assignee_name,
               btrim(COALESCE(cat.name, pcat.name)) AS category_name,
               COALESCE(cat.color, pcat.color) AS category_color,
               par.title AS parent_title, btrim(st.name) AS stage_name
        FROM tasks t
        JOIN projects p ON p.id = t.project_id
        LEFT JOIN tasks par ON par.id = t.parent_task_id
        LEFT JOIN users a ON a.id = t.assignee_id
        LEFT JOIN project_stages st ON st.id = t.stage_id
        LEFT JOIN project_categories cat  ON cat.id  = t.category_id
        LEFT JOIN project_categories pcat ON pcat.id = par.category_id
        WHERE {' AND '.join(where)}
        ORDER BY lower(p.name), p.id, COALESCE(t.parent_task_id, t.id) DESC,
                 (t.parent_task_id IS NOT NULL), t.id
    """, params).fetchall()

    today = date.today().isoformat()
    groups = {"project": {}, "stage": {}, "category": {}, "status": {}, "assignee": {}}
    totals = {"total": len(rows), "subtasks": 0, "overdue": 0,
              "new": 0, "open": 0, "in_progress": 0, "done": 0}

    def bump(dim, key, label, color, status):
        g = groups[dim].setdefault(key, {
            "key": str(key), "label": label, "color": color, "total": 0,
            "new": 0, "open": 0, "in_progress": 0, "done": 0})
        if label and label < g["label"]:      # "Hardware" over "hardware", whatever the row order
            g["label"] = label
        g["total"] += 1
        g[status] += 1

    for r in rows:
        s = r["status"]
        totals[s] += 1
        if r["parent_task_id"]:
            totals["subtasks"] += 1
        if s != "done" and r["due_date"] and str(r["due_date"])[:10] < today:
            totals["overdue"] += 1
        bump("project", r["project_id"], r["project_name"], r["project_color"], s)
        bump("category", (r["category_name"] or "").lower(), r["category_name"], r["category_color"], s)
        bump("stage", (r["stage_name"] or "").lower(), r["stage_name"], None, s)
        bump("status", s, s, None, s)
        bump("assignee", r["assignee_id"] or 0, r["assignee_name"], None, s)

    return {
        "totals": totals,
        "breakdown": {d: sorted(g.values(), key=lambda x: (-x["total"], x["label"] or ""))
                      for d, g in groups.items()},
        "tasks": [dict(r) for r in rows[:MAX_ROWS]],
        "truncated": len(rows) > MAX_ROWS,
    }


# ── Saved dashboards (personal to the user) ──────────────────────────────────

@router.get("")
def list_dashboards(user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    rows = db.execute(
        "SELECT id, name, config FROM cross_dashboards WHERE user_id=%s ORDER BY lower(name)",
        (user["user_id"],)).fetchall()
    return [dict(r) for r in rows]


@router.post("")
def create_dashboard(body: DashboardIn, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    _require_owned(db, user["user_id"])
    try:
        row = db.execute(
            "INSERT INTO cross_dashboards (user_id, name, config) VALUES (%s,%s,%s::jsonb) "
            "RETURNING id, name, config",
            (user["user_id"], body.name.strip(), json.dumps(body.config.model_dump(mode="json")))
        ).fetchone()
        db.commit()
    except psycopg2.errors.UniqueViolation:
        db.rollback()
        raise HTTPException(status_code=409, detail="You already have a dashboard with this name")
    return dict(row)


@router.put("/{dashboard_id}")
def update_dashboard(dashboard_id: int, body: DashboardIn,
                     user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    _require_owned(db, user["user_id"])
    try:
        row = db.execute(
            "UPDATE cross_dashboards SET name=%s, config=%s::jsonb, updated_at=now() "
            "WHERE id=%s AND user_id=%s RETURNING id, name, config",
            (body.name.strip(), json.dumps(body.config.model_dump(mode="json")),
             dashboard_id, user["user_id"])
        ).fetchone()
        db.commit()
    except psycopg2.errors.UniqueViolation:
        db.rollback()
        raise HTTPException(status_code=409, detail="You already have a dashboard with this name")
    if not row:
        raise HTTPException(status_code=404, detail="Dashboard not found")
    return dict(row)


@router.delete("/{dashboard_id}")
def delete_dashboard(dashboard_id: int, user=Depends(get_current_user), db: DbConn = Depends(get_db)):
    row = db.execute("DELETE FROM cross_dashboards WHERE id=%s AND user_id=%s RETURNING id",
                     (dashboard_id, user["user_id"])).fetchone()
    db.commit()
    if not row:
        raise HTTPException(status_code=404, detail="Dashboard not found")
    return {"ok": True}
