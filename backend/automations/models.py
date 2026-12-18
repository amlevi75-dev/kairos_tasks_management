"""
Automation rules data model.

Drop this module in next to your other SQLAlchemy models (wherever
tasks.py / projects.py / users.py live) and import Base from the same
place those do. Field names for the FKs (tasks.id, projects.id, users.id)
assume your existing tables are literally called that — rename to match
if yours differ.
"""
from sqlalchemy import (
    Column, Integer, String, Boolean, Text, DateTime, ForeignKey, func
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import relationship

from ..database import Base  # adjust import to wherever your declarative Base lives


class AutomationRule(Base):
    __tablename__ = "automation_rules"

    id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False)
    # null = applies across every project; otherwise scoped to one project
    project_id = Column(Integer, ForeignKey("projects.id", ondelete="CASCADE"), nullable=True)

    # one of the TRIGGER_EVENTS keys in engine.py, e.g. "task.status_changed"
    trigger_event = Column(String, nullable=False)

    # the AND/OR condition tree — see engine.py:evaluate_condition for the shape
    conditions = Column(JSONB, nullable=False, default=dict)

    enabled = Column(Boolean, nullable=False, default=True)
    # when true: evaluate + log to automation_runs, but never actually run the actions
    dry_run = Column(Boolean, nullable=False, default=False)
    # lower runs first when several rules match the same event
    priority = Column(Integer, nullable=False, default=100)

    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    actions = relationship(
        "AutomationAction", backref="rule", cascade="all, delete-orphan",
        order_by="AutomationAction.order",
    )


class AutomationAction(Base):
    __tablename__ = "automation_actions"

    id = Column(Integer, primary_key=True)
    rule_id = Column(Integer, ForeignKey("automation_rules.id", ondelete="CASCADE"), nullable=False)
    order = Column(Integer, nullable=False, default=0)

    # one of the ACTION_TYPES keys in engine.py, e.g. "set_status", "send_notification"
    action_type = Column(String, nullable=False)
    config = Column(JSONB, nullable=False, default=dict)


class AutomationRun(Base):
    """Audit trail — one row per rule evaluation against one event.
    This is what both the rule editor's dry-run panel and the rule list's
    'last triggered' / success-failure counts read from."""
    __tablename__ = "automation_runs"

    id = Column(Integer, primary_key=True)
    rule_id = Column(Integer, ForeignKey("automation_rules.id", ondelete="CASCADE"), nullable=False)
    task_id = Column(Integer, ForeignKey("tasks.id", ondelete="SET NULL"), nullable=True)
    trigger_event = Column(String, nullable=False)

    matched = Column(Boolean, nullable=False, default=False)
    # pending / running / success / failed / dead / skipped_dry_run / not_matched
    status = Column(String, nullable=False, default="pending")
    # one entry per action: {"action_id": 3, "action_type": "send_notification", "status": "success", "detail": "..."}
    action_results = Column(JSONB, nullable=False, default=list)
    error = Column(Text, nullable=True)

    started_at = Column(DateTime(timezone=True), server_default=func.now())
    finished_at = Column(DateTime(timezone=True), nullable=True)
