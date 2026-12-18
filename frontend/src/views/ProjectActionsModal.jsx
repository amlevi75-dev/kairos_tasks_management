import React, { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "../components/Icon";
import { SIG, tint } from "../signals";
import TaskTemplates from "./TaskTemplates";

export default function ProjectActionsModal({ project, members, categories, onClose }) {
  const [tab, setTab] = useState("templates");

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 620 }}>
        <div className="modal-header">
          <h2 className="modal-title">{tr("Actions —")} {project.name}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Close")}><Icon name="x" size={16} /></button>
        </div>

        <div role="tablist" style={{ display: "flex", borderBottom: "1px solid var(--border)", padding: "0 24px" }}>
          {[["templates", "calendar", "Scheduled Tasks"], ["overdue", "bell-ring", "Overdue Alerts"]].map(([t, icon, label]) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              style={{
                display: "inline-flex", alignItems: "center", gap: 6,
                padding: "10px 14px", border: "none", background: "transparent",
                color: tab === t ? "var(--accent-text)" : "var(--text-muted)",
                borderBottom: tab === t ? "2px solid var(--accent-text)" : "2px solid transparent",
                fontSize: 13, fontWeight: 500, cursor: "pointer", whiteSpace: "nowrap",
              }}
            >
              <Icon name={icon} size={14} />{tr(label)}
            </button>
          ))}
        </div>

        {tab === "templates" && (
          <div className="modal-body">
            <TaskTemplates projectId={project.id} members={members} categories={categories} />
          </div>
        )}

        {tab === "overdue" && (
          <div className="modal-body">
            <OverdueRulePanel projectId={project.id} />
          </div>
        )}
      </div>
    </div>
  );
}

function OverdueRulePanel({ projectId }) {
  const [rule, setRule] = useState({ enabled: false, notify_assignee: true, escalate_priority: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => { void load(); }, [projectId]);

  async function load() {
    setLoading(true);
    try {
      const r = await apiFetch(`/projects/${projectId}/overdue-rule`);
      setRule({
        enabled: Boolean(r.enabled),
        notify_assignee: r.notify_assignee !== false,
        escalate_priority: r.escalate_priority || "",
      });
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      await apiFetch(`/projects/${projectId}/overdue-rule`, {
        method: "PUT",
        body: JSON.stringify({
          enabled: rule.enabled,
          notify_assignee: rule.notify_assignee,
          escalate_priority: rule.escalate_priority || null,
        }),
      });
      setSaved(true);
    } catch (e) {
      setError(e.message || tr("Could not save"));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div style={{ color: "var(--text-muted)", fontSize: 13 }}>{tr("Loading…")}</div>;

  return (
    <div>
      <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 14 }}>
        {tr("Runs automatically once a task's due date has passed while it's still open. Fires once per task — won't repeat on tasks it already handled.")}
      </p>

      {error && (
        <div style={{ color: SIG.red, fontSize: 13, background: tint(SIG.red, 10), padding: "8px 12px", borderRadius: 6, marginBottom: 12 }}>
          {error}
        </div>
      )}

      <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
        <input type="checkbox" checked={rule.enabled}
               onChange={(e) => setRule({ ...rule, enabled: e.target.checked })} />
        {tr("Enable overdue alerts for this project")}
      </label>

      <div style={{ opacity: rule.enabled ? 1 : 0.5, pointerEvents: rule.enabled ? "auto" : "none" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
          <input type="checkbox" checked={rule.notify_assignee}
                 onChange={(e) => setRule({ ...rule, notify_assignee: e.target.checked })} />
          {tr("Email the assignee when a task becomes overdue")}
        </label>

        <div className="form-group">
          <label className="form-label">{tr("Also escalate priority to")}</label>
          <select className="input" style={{ maxWidth: 220 }} value={rule.escalate_priority}
                  onChange={(e) => setRule({ ...rule, escalate_priority: e.target.value })}>
            <option value="">{tr("Don't change priority")}</option>
            <option value="low">{tr("Low")}</option>
            <option value="medium">{tr("Medium")}</option>
            <option value="high">{tr("High")}</option>
            <option value="critical">{tr("Critical")}</option>
          </select>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 16 }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={save}>
          {saving ? tr("Saving…") : tr("Save")}
        </button>
        {saved && <span style={{ fontSize: 12, color: SIG.green }}>{tr("Saved")}</span>}
      </div>
    </div>
  );
}
