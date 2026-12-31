"""
Automation rule CRUD + /meta (drives the frontend's rule builder) + /test
(dry-run condition evaluation, no side effects) + per-rule run history.

Access model:
  - A system admin (user.is_admin) sees and manages every rule, including
    "global" rules (project_id IS NULL, which match any project).
  - Anyone else only sees/manages rules scoped to a project where THEY hold
    the 'owner' role (project_members.role = 'owner') — never global rules,
    and never another project's rules, even one they're a member of but
    don't own. This mirrors how Kairos already treats project ownership
    everywhere else (project settings, etc.).
  - /meta's own "projects" list is filtered the same way, so the rule
    editor's project picker never offers a project the caller can't
    actually use, and "is_admin" is included so the frontend can hide the
    "all projects" (global) option entirely for non-admins.

Mount in main.py:  app.include_router(automations_router, prefix="/api", tags=["automations"])
"""

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional, Any

from database import get_db
from auth_helper import get_current_user

from automations.engine import (
    TRIGGER_EVENTS, ACTION_TYPES, CONDITION_FIELDS, OPERATORS, STATUSES, PRIORITIES,
    LOGBOOK_SEVERITIES, TEMPLATE_VARIABLES, evaluate_condition,
)

router = APIRouter(prefix="/automations", tags=["automations"])


class ActionIn(BaseModel):
    order: int = 0
    action_type: str
    config: dict = {}


class RuleIn(BaseModel):
    name: str
    project_id: Optional[int] = None
    trigger_event: str
    conditions: dict = {"op": "AND", "conditions": []}
    enabled: bool = True
    dry_run: bool = False
    priority: int = 100
    actions: list[ActionIn] = []


class TestIn(BaseModel):
    conditions: dict
    sample_task: dict


def _is_admin(user) -> bool:
    return bool(user.get("is_admin"))


def _owned_project_ids(db, user_id) -> set:
    rows = db.execute(
        "SELECT project_id FROM project_members WHERE user_id = %s AND role = 'owner'",
        (user_id,),
    ).fetchall()
    return {r["project_id"] for r in rows}


def _authorize_rule(db, user, rule) -> None:
    """Raise 403 unless user is admin or owns rule['project_id']. A rule
    with project_id IS NULL (global) is admin-only, full stop."""
    if _is_admin(user):
        return
    if rule["project_id"] is None or rule["project_id"] not in _owned_project_ids(db, user["user_id"]):
        raise HTTPException(status_code=403, detail="You can only manage automation rules for projects you own")


@router.get("/meta")
def get_meta(db=Depends(get_db), user=Depends(get_current_user)):
    admin = _is_admin(user)
    if admin:
        projects = db.execute("SELECT id, name FROM projects WHERE archived = 0 ORDER BY name").fetchall()
    else:
        owned = _owned_project_ids(db, user["user_id"])
        projects = (
            db.execute(
                "SELECT id, name FROM projects WHERE archived = 0 AND id = ANY(%s) ORDER BY name",
                (list(owned),),
            ).fetchall()
            if owned else []
        )
    users = db.execute("SELECT id, display_name FROM users WHERE is_active = 1 ORDER BY display_name").fetchall()
    # Every category across every project, each tagged with its project_id —
    # the frontend filters this list down to whichever project is selected
    # as the create_task action's target_project_id, since categories are
    # project-scoped (project_categories.project_id), not global.
    categories = db.execute(
        "SELECT id, project_id, name, color FROM project_categories ORDER BY project_id, name"
    ).fetchall()
    # Only id/display_name/enabled — never api_key or logbook_id, this is
    # a public-to-any-logged-in-user endpoint (meta drives the rule
    # builder UI for anyone who can see Automations, not just admins).
    logbook_integrations = db.execute(
        "SELECT id, display_name, enabled FROM logbook_integrations ORDER BY display_name"
    ).fetchall()
    webhook_integrations = db.execute(
        "SELECT id, display_name, enabled FROM webhook_integrations ORDER BY display_name"
    ).fetchall()
    return {
        "is_admin": admin,
        "triggers": TRIGGER_EVENTS,
        "action_types": ACTION_TYPES,
        "fields": CONDITION_FIELDS,
        "operators": OPERATORS,
        "statuses": STATUSES,
        "priorities": PRIORITIES,
        "logbook_severities": LOGBOOK_SEVERITIES,
        "template_variables": TEMPLATE_VARIABLES,
        "projects": [{"value": p["id"], "label": p["name"]} for p in projects],
        "users": [{"id": u["id"], "display_name": u["display_name"]} for u in users],
        "categories": [
            {"id": c["id"], "project_id": c["project_id"], "name": c["name"], "color": c["color"]}
            for c in categories
        ],
        "logbook_integrations": [
            {"id": i["id"], "display_name": i["display_name"], "enabled": i["enabled"]}
            for i in logbook_integrations
        ],
        "webhook_integrations": [
            {"id": i["id"], "display_name": i["display_name"], "enabled": i["enabled"]}
            for i in webhook_integrations
        ],
    }


@router.get("")
def list_rules(db=Depends(get_db), user=Depends(get_current_user)):
    if _is_admin(user):
        rows = db.execute("SELECT * FROM automation_rules ORDER BY priority, name").fetchall()
    else:
        owned = _owned_project_ids(db, user["user_id"])
        rows = (
            db.execute(
                "SELECT * FROM automation_rules WHERE project_id = ANY(%s) ORDER BY priority, name",
                (list(owned),),
            ).fetchall()
            if owned else []
        )
    actions = {}   # one query for every rule's actions, not one per rule
    if rows:
        for a in db.execute(
            "SELECT * FROM automation_actions WHERE rule_id = ANY(%s) ORDER BY position",
            ([r["id"] for r in rows],),
        ).fetchall():
            actions.setdefault(a["rule_id"], []).append(a)
    return [_rule_out(db, r, actions.get(r["id"], [])) for r in rows]


@router.post("")
def create_rule(body: RuleIn, db=Depends(get_db), user=Depends(get_current_user)):
    if not _is_admin(user):
        # Non-admins can't create a global rule (project_id None), and can
        # only target a project they own — never one they're merely a
        # member/viewer of, and never someone else's project.
        if body.project_id is None or body.project_id not in _owned_project_ids(db, user["user_id"]):
            raise HTTPException(status_code=403, detail="You can only create automation rules for projects you own")
    row = db.execute(
        """
        INSERT INTO automation_rules (name, project_id, trigger_event, conditions, enabled, dry_run, priority, created_by)
        VALUES (%s, %s, %s, %s::jsonb, %s, %s, %s, %s)
        RETURNING *
        """,
        (body.name, body.project_id, body.trigger_event, json.dumps(body.conditions),
         body.enabled, body.dry_run, body.priority, user["user_id"]),
    ).fetchone()
    _save_actions(db, row["id"], body.actions)
    db.commit()
    return _rule_out(db, row)


@router.put("/{rule_id}")
def update_rule(rule_id: int, body: RuleIn, db=Depends(get_db), user=Depends(get_current_user)):
    existing = db.execute("SELECT * FROM automation_rules WHERE id = %s", (rule_id,)).fetchone()
    if not existing:
        raise HTTPException(404, "rule not found")
    _authorize_rule(db, user, existing)
    if not _is_admin(user):
        # Also block reassigning the rule to a project they don't own, or
        # to global (None) — same restriction as creating a new rule.
        if body.project_id is None or body.project_id not in _owned_project_ids(db, user["user_id"]):
            raise HTTPException(status_code=403, detail="You can only assign automation rules to projects you own")
    row = db.execute(
        """
        UPDATE automation_rules SET
            name=%s, project_id=%s, trigger_event=%s, conditions=%s::jsonb,
            enabled=%s, dry_run=%s, priority=%s, updated_at=now()
        WHERE id=%s
        RETURNING *
        """,
        (body.name, body.project_id, body.trigger_event, json.dumps(body.conditions),
         body.enabled, body.dry_run, body.priority, rule_id),
    ).fetchone()
    db.execute("DELETE FROM automation_actions WHERE rule_id = %s", (rule_id,))
    _save_actions(db, rule_id, body.actions)
    db.commit()
    return _rule_out(db, row)


@router.delete("/{rule_id}")
def delete_rule(rule_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    existing = db.execute("SELECT * FROM automation_rules WHERE id = %s", (rule_id,)).fetchone()
    if not existing:
        return {"ok": True}  # already gone — same end state, no need to 404 a delete
    _authorize_rule(db, user, existing)
    db.execute("DELETE FROM automation_rules WHERE id = %s", (rule_id,))
    db.commit()
    return {"ok": True}


@router.patch("/{rule_id}/toggle")
def toggle_rule(rule_id: int, db=Depends(get_db), user=Depends(get_current_user)):
    existing = db.execute("SELECT * FROM automation_rules WHERE id = %s", (rule_id,)).fetchone()
    if not existing:
        raise HTTPException(404, "rule not found")
    _authorize_rule(db, user, existing)
    row = db.execute(
        "UPDATE automation_rules SET enabled = NOT enabled, updated_at = now() WHERE id = %s RETURNING *",
        (rule_id,),
    ).fetchone()
    db.commit()
    return {"enabled": row["enabled"]}


@router.post("/test")
def test_conditions(body: TestIn, user=Depends(get_current_user)):
    """Dry-run: evaluate a condition tree against a pasted sample task. No DB writes."""
    matched = evaluate_condition(body.conditions, body.sample_task)
    return {"matched": matched}


@router.get("/{rule_id}/runs")
def rule_runs(rule_id: int, limit: int = 50, db=Depends(get_db), user=Depends(get_current_user)):
    existing = db.execute("SELECT * FROM automation_rules WHERE id = %s", (rule_id,)).fetchone()
    if not existing:
        raise HTTPException(404, "rule not found")
    _authorize_rule(db, user, existing)
    rows = db.execute(
        "SELECT * FROM automation_runs WHERE rule_id = %s ORDER BY started_at DESC LIMIT %s",
        (rule_id, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def _save_actions(db, rule_id, actions: list):
    for a in actions:
        db.execute(
            "INSERT INTO automation_actions (rule_id, position, action_type, config) VALUES (%s, %s, %s, %s::jsonb)",
            (rule_id, a.order, a.action_type, json.dumps(a.config)),
        )


def _rule_out(db, rule, actions=None) -> dict:
    if actions is None:
        actions = db.execute(
            "SELECT * FROM automation_actions WHERE rule_id = %s ORDER BY position", (rule["id"],)
        ).fetchall()
    out = dict(rule)
    out["actions"] = [
        {"order": a["position"], "action_type": a["action_type"], "config": a["config"]}
        for a in actions
    ]
    return out
