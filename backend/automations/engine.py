"""
Catalogs (triggers/fields/operators/actions) that drive the frontend's
meta-driven rule builder (Automations.jsx / RuleEditor.jsx /
ConditionBuilder.jsx / ActionBuilder.jsx), plus the condition-tree
evaluator. Nothing here touches the DB — build_context() takes a plain
task dict and returns the flat dict the evaluator reads.
"""

TRIGGER_EVENTS = {
    "task_created":        {"label": "Task created"},
    "task_status_changed": {"label": "Task status changed"},
    "task_overdue":        {"label": "Task overdue"},
    "collaborator_added":  {"label": "Collaborator added"},
    "subtask_added":       {"label": "Sub-task added"},   # runs against the PARENT task
    "comment_added":       {"label": "Comment added"},
}

ACTION_TYPES = {
    "create_task":        {"label": "Open a new task"},
    "send_email":         {"label": "Email the assignee"},
    "add_comment":        {"label": "Add a comment"},
    "set_priority":       {"label": "Change priority"},
    "set_status":         {"label": "Change status"},
    "post_logbook_event": {"label": "Push to Logbook (external)"},
    "call_webhook":       {"label": "Call a webhook (generic)"},
}

# Shown in the UI next to every template field (title/body/description/etc.)
# so a rule author doesn't have to guess what's available. Keep this list in
# sync with render_template()'s actual substitutions below — it's the single
# source of truth for "what variables exist" in both places.
TEMPLATE_VARIABLES = [
    {"token": "{{task.title}}",         "description": "Task title"},
    {"token": "{{task.id}}",            "description": "Task id (number)"},
    {"token": "{{task.status}}",         "description": "Current status"},
    {"token": "{{task.priority}}",       "description": "Current priority (Kairos terms: low/medium/high/critical)"},
    {"token": "{{task.mapped_priority}}", "description": "Priority translated through the action's priority mapping, if one is set — falls back to task.priority otherwise"},
    {"token": "{{task.project_name}}",   "description": "Project name"},
    {"token": "{{task.assignee_name}}",  "description": "Assignee's display name (blank if unassigned)"},
    {"token": "{{task.due_date}}",       "description": "Due date, as stored (blank if none)"},
    {"token": "{{task.description}}",    "description": "Task description"},
    {"token": "{{date}}",                "description": "Today's date (dd-mm-yyyy)"},
    {"token": "{{old_status}}",          "description": "Previous status — only set on the \"Task status changed\" trigger"},
    {"token": "{{new_status}}",          "description": "New status — only set on the \"Task status changed\" trigger"},
    {"token": "{{days_overdue}}",        "description": "Days past due — only set on the \"Task overdue\" trigger"},
    {"token": "{{actor_name}}",          "description": "Who added the collaborator, sub-task or comment — only set on those three triggers"},
    {"token": "{{collaborator_name}}",   "description": "The added collaborator's display name — only set on the \"Collaborator added\" trigger"},
    {"token": "{{subtask.id}}",          "description": "The new sub-task's id — only set on the \"Sub-task added\" trigger"},
    {"token": "{{subtask.title}}",       "description": "The new sub-task's title — only set on the \"Sub-task added\" trigger"},
    {"token": "{{comment}}",             "description": "The comment's text — only set on the \"Comment added\" trigger"},
]

# Drives the post_logbook_event action's severity select — same scale the
# 3rd-party Logbook API itself uses (per INTEGRATION_API.md section 4).
LOGBOOK_SEVERITIES = [
    {"value": "low", "label": "Low"},
    {"value": "medium", "label": "Medium"},
    {"value": "high", "label": "High"},
    {"value": "critical", "label": "Critical"},
]

# Drives ConditionBuilder.jsx's field dropdown and, per field, which value
# widget it renders (enum -> select from `source` or `values`; user ->
# assignee select; number -> number input; text -> free text).
CONDITION_FIELDS = {
    "status":       {"label": "Status",       "type": "enum",   "source": "statuses"},
    "new_status":   {"label": "New status",   "type": "enum",   "source": "statuses"},  # task_status_changed only
    "priority":     {"label": "Priority",     "type": "enum",   "values": ["low", "medium", "high", "critical"]},
    "project_id":   {"label": "Project",      "type": "enum",   "source": "projects"},
    "assignee_id":  {"label": "Assignee",     "type": "user"},
    "title":        {"label": "Title",        "type": "text"},
    "days_overdue": {"label": "Days overdue", "type": "number"},  # task_overdue only
    "collaborator_id": {"label": "Added collaborator", "type": "user"},  # collaborator_added only
    "subtask_title":   {"label": "Sub-task title",     "type": "text"},  # subtask_added only
    "comment":         {"label": "Comment text",       "type": "text"},  # comment_added only
}

OPERATORS = {
    "text":   [["eq", "is"], ["neq", "is not"], ["contains", "contains"], ["not_contains", "does not contain"]],
    "enum":   [["eq", "is"], ["neq", "is not"], ["in", "is any of"], ["not_in", "is none of"]],
    "user":   [["eq", "is"], ["neq", "is not"], ["in", "is any of"]],
    "number": [["eq", "="], ["neq", "≠"], ["gt", ">"], ["gte", "≥"], ["lt", "<"], ["lte", "≤"]],
}

STATUSES = [
    {"value": "new", "label": "New"},
    {"value": "open", "label": "Open"},
    {"value": "in_progress", "label": "In progress"},
    {"value": "done", "label": "Done"},
]

# Drives both the set_priority action's value select AND, now, the
# create_task action's optional priority field.
PRIORITIES = [
    {"value": "low", "label": "Low"},
    {"value": "medium", "label": "Medium"},
    {"value": "high", "label": "High"},
    {"value": "critical", "label": "Critical"},
]

# Fixed operator table — deliberately not eval()-based, so a malformed or
# hostile rule can only fail to match, never execute code.
def _same(a, b):
    # The rule editor's <select>s save ids as strings ("5") while the task row
    # holds integers (5), so an id must match in either form.
    if isinstance(a, int) and isinstance(b, str):
        return str(a) == b
    return a == b


def _in(a, b):
    return any(_same(a, x) for x in b) if isinstance(b, (list, tuple, set)) else False


_OPS = {
    "eq":           _same,
    "neq":          lambda a, b: not _same(a, b),
    "contains":     lambda a, b: isinstance(a, str) and isinstance(b, str) and b.lower() in a.lower(),
    "not_contains": lambda a, b: not (isinstance(a, str) and isinstance(b, str) and b.lower() in a.lower()),
    "in":           _in,
    "not_in":       lambda a, b: not _in(a, b),
    "gt":           lambda a, b: a is not None and b is not None and a > b,
    "gte":          lambda a, b: a is not None and b is not None and a >= b,
    "lt":           lambda a, b: a is not None and b is not None and a < b,
    "lte":          lambda a, b: a is not None and b is not None and a <= b,
}


def evaluate_condition(node, ctx: dict) -> bool:
    """
    node is either a group ({"op": "AND"|"OR", "conditions": [...]}) or a
    leaf ({"field", "op", "value"}). Tolerant of malformed nodes — returns
    False rather than raising, so a bad rule just never matches instead of
    crashing the dispatcher for every task event.
    """
    if not isinstance(node, dict):
        return False

    op = node.get("op")
    if op in ("AND", "OR"):
        children = node.get("conditions") or []
        if not children:
            return True  # empty group always matches, same as the UI's own hint text
        results = (evaluate_condition(c, ctx) for c in children)
        return all(results) if op == "AND" else any(results)

    field = node.get("field")
    leaf_op = node.get("op")
    value = node.get("value")
    if field is None or leaf_op not in _OPS:
        return False
    actual = ctx.get(field)
    try:
        return _OPS[leaf_op](actual, value)
    except Exception:
        return False


def build_context(task: dict, event: str, old_status: str | None = None, new_status: str | None = None) -> dict:
    ctx = {
        "status": task.get("status"),
        "priority": task.get("priority"),
        "project_id": task.get("project_id"),
        "assignee_id": task.get("assignee_id"),
        "title": task.get("title"),
        "days_overdue": task.get("days_overdue"),
    }
    if event == "task_status_changed":
        ctx["new_status"] = new_status
        ctx["old_status"] = old_status
    event_data = task.get("event_data") or {}
    for field in ("collaborator_id", "subtask_title", "comment"):
        if field in event_data:
            ctx[field] = event_data[field]
    return ctx


def render_template(
    template: str,
    task: dict,
    old_status: str | None = None,
    new_status: str | None = None,
    priority_map: dict | None = None,
) -> str:
    """
    Minimal {{var}} templating — not a full template engine, just plain
    string substitution (no loops/conditionals), deliberately: these
    templates are user-entered strings stored in automation_actions.config,
    same "never eval()" posture as the condition evaluator above.

    priority_map translates Kairos's own priority terms (low/medium/high/
    critical) into whatever terms an external system uses — e.g.
    {"critical": "urgent", "high": "high", ...} — purely for
    {{task.mapped_priority}}; every other variable is unaffected. Pass the
    mapping that action/integration has configured, if any. A value that
    isn't in the map falls back to the raw Kairos priority unchanged.

    task["event_data"], when present, holds what was added (collaborator,
    sub-task or comment) — see automations/tasks.py:dispatch_event.
    """
    import datetime

    if not template:
        return template

    priority = task.get("priority") or ""
    mapped_priority = (priority_map or {}).get(priority, priority)
    days_overdue = task.get("days_overdue")
    event_data = task.get("event_data") or {}

    values = {
        "task.title":          task.get("title", "") or "",
        "task.id":             task.get("id", ""),
        "task.status":         task.get("status", "") or "",
        "task.priority":       priority,
        "task.mapped_priority": mapped_priority,
        "task.project_name":   task.get("project_name", "") or "",
        "task.assignee_name":  task.get("assignee_name", "") or "",
        "task.due_date":       task.get("due_date", "") or "",
        "task.description":    task.get("description", "") or "",
        "date":                datetime.date.today().strftime("%d-%m-%Y"),
        "old_status":          old_status or "",
        "new_status":          new_status or "",
        "days_overdue":        days_overdue if days_overdue is not None else "",
        "actor_name":          event_data.get("actor_name", ""),
        "collaborator_name":   event_data.get("collaborator_name", ""),
        "subtask.id":          event_data.get("subtask_id", ""),
        "subtask.title":       event_data.get("subtask_title", ""),
        # Last on purpose: a "{{...}}" typed inside a comment stays as text.
        "comment":             event_data.get("comment", ""),
    }

    out = template
    for key, val in values.items():
        out = out.replace("{{" + key + "}}", str(val))
    return out
