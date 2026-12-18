"""
Task template CRUD + preview + manual "run now".

Mount in your app with:  app.include_router(task_templates_router)
(see INSTALL.md for the exact snippet).

Dependencies match what routes/tasks.py already imports: get_db/DbConn
from database.py, get_current_user from auth_helper.py, and
check_project_access from routes/projects.py.
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from datetime import time, datetime
from typing import Optional

from task_templates.service import compute_next_run_at, preview_next_runs, run_due_templates

from database import get_db
from auth_helper import get_current_user
from routes.projects import check_project_access

router = APIRouter(prefix="/projects/{project_id}/task-templates", tags=["task-templates"])


class TemplateIn(BaseModel):
    name: str
    title_template: str
    description: Optional[str] = None
    default_assignee_id: Optional[int] = None
    default_priority: Optional[str] = None
    default_category_id: Optional[int] = None
    due_offset_days: Optional[int] = None

    schedule_type: str          # 'daily' | 'weekly' | 'monthly'
    time_of_day: time
    days_of_week: Optional[list[int]] = None   # weekly: 0=Mon..6=Sun
    day_of_month: Optional[int] = None         # monthly: 1-28

    enabled: bool = True


class PreviewIn(BaseModel):
    schedule_type: str
    time_of_day: time
    days_of_week: Optional[list[int]] = None
    day_of_month: Optional[int] = None


def _template_out(row) -> dict:
    return {
        "id": row["id"],
        "project_id": row["project_id"],
        "name": row["name"],
        "title_template": row["title_template"],
        "description": row["description"],
        "default_assignee_id": row["default_assignee_id"],
        "default_priority": row["default_priority"],
        "default_category_id": row["default_category_id"],
        "due_offset_days": row["due_offset_days"],
        "schedule_type": row["schedule_type"],
        "time_of_day": str(row["time_of_day"]),
        "days_of_week": row["days_of_week"],
        "day_of_month": row["day_of_month"],
        "enabled": row["enabled"],
        "next_run_at": row["next_run_at"].isoformat() if row["next_run_at"] else None,
        "last_created_at": row["last_created_at"].isoformat() if row["last_created_at"] else None,
        "last_created_task_id": row["last_created_task_id"],
    }


@router.get("")
def list_templates(project_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="viewer")
    rows = db.execute(
        "SELECT * FROM task_templates WHERE project_id = %s ORDER BY name",
        (project_id,),
    ).fetchall()
    return [_template_out(r) for r in rows]


@router.post("")
def create_template(project_id: int, body: TemplateIn, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="member")
    _validate_schedule(body)

    next_run = compute_next_run_at({
        "schedule_type": body.schedule_type,
        "time_of_day": body.time_of_day,
        "days_of_week": body.days_of_week,
        "day_of_month": body.day_of_month,
    })

    row = db.execute(
        """
        INSERT INTO task_templates (
            project_id, name, title_template, description, default_assignee_id,
            default_priority, default_category_id, due_offset_days,
            schedule_type, time_of_day, days_of_week, day_of_month,
            enabled, next_run_at, created_by
        ) VALUES (%s,%s,%s,%s,%s, %s,%s,%s, %s,%s,%s,%s, %s,%s,%s)
        RETURNING *
        """,
        (
            project_id, body.name, body.title_template, body.description, body.default_assignee_id,
            body.default_priority, body.default_category_id, body.due_offset_days,
            body.schedule_type, body.time_of_day, body.days_of_week, body.day_of_month,
            body.enabled, next_run, user["user_id"],
        ),
    ).fetchone()
    db.commit()
    return _template_out(row)


@router.put("/{template_id}")
def update_template(project_id: int, template_id: int, body: TemplateIn, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="member")
    _validate_schedule(body)

    existing = db.execute(
        "SELECT id FROM task_templates WHERE id = %s AND project_id = %s", (template_id, project_id)
    ).fetchone()
    if not existing:
        raise HTTPException(404, "template not found")

    # Schedule may have changed — recompute next_run_at from now, don't keep the stale one.
    next_run = compute_next_run_at({
        "schedule_type": body.schedule_type,
        "time_of_day": body.time_of_day,
        "days_of_week": body.days_of_week,
        "day_of_month": body.day_of_month,
    })

    row = db.execute(
        """
        UPDATE task_templates SET
            name=%s, title_template=%s, description=%s, default_assignee_id=%s,
            default_priority=%s, default_category_id=%s, due_offset_days=%s,
            schedule_type=%s, time_of_day=%s, days_of_week=%s, day_of_month=%s,
            enabled=%s, next_run_at=%s, updated_at=now()
        WHERE id=%s
        RETURNING *
        """,
        (
            body.name, body.title_template, body.description, body.default_assignee_id,
            body.default_priority, body.default_category_id, body.due_offset_days,
            body.schedule_type, body.time_of_day, body.days_of_week, body.day_of_month,
            body.enabled, next_run, template_id,
        ),
    ).fetchone()
    db.commit()
    return _template_out(row)


@router.delete("/{template_id}")
def delete_template(project_id: int, template_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="member")
    db.execute("DELETE FROM task_templates WHERE id=%s AND project_id=%s", (template_id, project_id))
    db.commit()
    return {"ok": True}


@router.patch("/{template_id}/toggle")
def toggle_template(project_id: int, template_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="member")
    row = db.execute(
        "UPDATE task_templates SET enabled = NOT enabled, updated_at = now() WHERE id=%s AND project_id=%s RETURNING *",
        (template_id, project_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "template not found")
    db.commit()
    return _template_out(row)


@router.post("/preview")
def preview(project_id: int, body: PreviewIn, db=Depends(get_db), user=Depends(get_current_user)):
    """Next 5 occurrences for the schedule the user is currently editing — no DB write."""
    check_project_access(db, project_id, user["user_id"], min_role="viewer")
    try:
        runs = preview_next_runs({
            "schedule_type": body.schedule_type,
            "time_of_day": body.time_of_day,
            "days_of_week": body.days_of_week,
            "day_of_month": body.day_of_month,
        }, count=5)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"next_runs": [r.isoformat() for r in runs]}


@router.post("/{template_id}/run-now")
def run_now(project_id: int, template_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    """Manual trigger — fires the template immediately, independent of its schedule."""
    check_project_access(db, project_id, user["user_id"], min_role="member")
    template = db.execute(
        "SELECT * FROM task_templates WHERE id=%s AND project_id=%s", (template_id, project_id)
    ).fetchone()
    if not template:
        raise HTTPException(404, "template not found")

    from task_templates.service import _create_task_from_template  # same helper the tick uses
    task_id = _create_task_from_template(db, template)
    db.execute(
        "UPDATE task_templates SET last_created_at = now(), last_created_task_id = %s WHERE id = %s",
        (task_id, template_id),
    )
    db.commit()
    return {"task_id": task_id}


def _validate_schedule(body: TemplateIn):
    if body.schedule_type == "weekly" and not body.days_of_week:
        raise HTTPException(400, "weekly schedule requires at least one day_of_week")
    if body.schedule_type == "monthly" and not (body.day_of_month and 1 <= body.day_of_month <= 28):
        raise HTTPException(400, "monthly schedule requires day_of_month between 1 and 28")
