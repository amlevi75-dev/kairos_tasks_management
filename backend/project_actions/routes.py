"""
GET/PUT the per-project overdue rule. One row per project, upserted.

Mount in main.py:  app.include_router(project_actions_router, prefix="/api", tags=["project-actions"])
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from typing import Optional

from database import get_db
from auth_helper import get_current_user
from routes.projects import check_project_access

router = APIRouter(prefix="/projects/{project_id}/overdue-rule", tags=["project-actions"])


class OverdueRuleIn(BaseModel):
    enabled: bool = False
    notify_assignee: bool = True
    escalate_priority: Optional[str] = None


@router.get("")
def get_rule(project_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="viewer")
    row = db.execute(
        "SELECT * FROM project_overdue_rules WHERE project_id = %s", (project_id,)
    ).fetchone()
    if not row:
        return {
            "project_id": project_id,
            "enabled": False,
            "notify_assignee": True,
            "escalate_priority": None,
        }
    return dict(row)


@router.put("")
def save_rule(project_id: int, body: OverdueRuleIn, db=Depends(get_db), user=Depends(get_current_user)):
    check_project_access(db, project_id, user["user_id"], min_role="member")
    row = db.execute(
        """
        INSERT INTO project_overdue_rules (project_id, enabled, notify_assignee, escalate_priority, updated_at)
        VALUES (%s, %s, %s, %s, now())
        ON CONFLICT (project_id) DO UPDATE SET
            enabled = EXCLUDED.enabled,
            notify_assignee = EXCLUDED.notify_assignee,
            escalate_priority = EXCLUDED.escalate_priority,
            updated_at = now()
        RETURNING *
        """,
        (project_id, body.enabled, body.notify_assignee, body.escalate_priority),
    ).fetchone()
    db.commit()
    return dict(row)
