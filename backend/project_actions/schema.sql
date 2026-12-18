-- Per-project "overdue" rule: once a task's due date has passed while it's
-- still open, optionally email the assignee and/or escalate its priority.
-- One row per project (enabled defaults to false, so adding this doesn't
-- change behavior for any project until someone opts in via the UI).

CREATE TABLE IF NOT EXISTS project_overdue_rules (
    project_id        INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    enabled           BOOLEAN NOT NULL DEFAULT false,
    notify_assignee   BOOLEAN NOT NULL DEFAULT true,
    escalate_priority TEXT,                 -- null = don't change priority; else low/medium/high/critical
    updated_at        TIMESTAMP NOT NULL DEFAULT now()
);

-- Tracks which tasks have already had the overdue rule applied, so it fires
-- at most once per task instead of re-sending the email / re-escalating the
-- priority on every tick for as long as the task stays overdue.
CREATE TABLE IF NOT EXISTS task_overdue_escalations (
    task_id      INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    escalated_at TIMESTAMP NOT NULL DEFAULT now()
);
