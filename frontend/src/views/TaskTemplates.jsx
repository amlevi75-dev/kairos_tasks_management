import React, { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "../components/Icon";
import { SIG } from "../signals";
import TaskTemplateEditor from "../components/TaskTemplateEditor";

const DAY_SHORT = [tr("Mon"), tr("Tue"), tr("Wed"), tr("Thu"), tr("Fri"), tr("Sat"), tr("Sun")];

function scheduleSummary(t) {
  const time = (t.time_of_day || "").slice(0, 5);
  if (t.schedule_type === "daily") return tr("Daily at {time}", { time });
  if (t.schedule_type === "weekly") {
    const days = (t.days_of_week || []).map((d) => DAY_SHORT[d]).join("/");
    return tr("{days} at {time}", { days, time });
  }
  if (t.schedule_type === "monthly") return tr("Day {day} of month at {time}", { day: t.day_of_month, time });
  return "";
}

export default function TaskTemplates({ projectId, members, categories }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null = closed, {} = new, {...} = edit
  const [runningId, setRunningId] = useState(null);

  useEffect(() => { void load(); }, [projectId]);

  async function load() {
    setLoading(true);
    try {
      setTemplates(await apiFetch(`/projects/${projectId}/task-templates`));
    } finally {
      setLoading(false);
    }
  }

  async function toggle(t) {
    await apiFetch(`/projects/${projectId}/task-templates/${t.id}/toggle`, { method: "PATCH" });
    void load();
  }

  async function remove(t) {
    if (!window.confirm(tr('Delete template "{name}"?', { name: t.name }))) return;
    await apiFetch(`/projects/${projectId}/task-templates/${t.id}`, { method: "DELETE" });
    void load();
  }

  async function runNow(t) {
    setRunningId(t.id);
    try {
      await apiFetch(`/projects/${projectId}/task-templates/${t.id}/run-now`, { method: "POST" });
      void load();
    } finally {
      setRunningId(null);
    }
  }

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h3 style={{ margin: 0 }}>{tr("Task templates")}</h3>
        <button className="btn btn-primary btn-sm" onClick={() => setEditing({})}>
          <Icon name="plus" /> {tr("New template")}
        </button>
      </div>

      {loading && <div style={{ color: "var(--text-muted)" }}>{tr("Loading...")}</div>}

      {!loading && templates.length === 0 && (
        <div style={{ color: "var(--text-muted)" }}>
          {tr("No templates yet. Templates auto-create a task on a schedule you set.")}
        </div>
      )}

      {templates.map((t) => (
        <div
          key={t.id}
          style={{
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "10px 12px", marginBottom: 8,
            background: "var(--bg-surface)", border: "1px solid var(--border-soft)",
            borderRadius: "var(--radius-lg)",
          }}
        >
          <div>
            <div style={{ fontWeight: 600 }}>{t.name}</div>
            <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
              {scheduleSummary(t)}
              {t.last_created_at && (
                <> · {tr("last created")} {new Date(t.last_created_at).toLocaleString()}</>
              )}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              className="btn-ghost btn-sm"
              title={t.enabled ? tr("Enabled") : tr("Disabled")}
              onClick={() => toggle(t)}
              style={{ color: t.enabled ? SIG.green : "var(--text-muted)" }}
            >
              <Icon name={t.enabled ? "check-circle" : "circle"} />
            </button>
            <button className="btn-ghost btn-sm" disabled={runningId === t.id} onClick={() => runNow(t)}>
              {runningId === t.id ? tr("Running...") : tr("Create now")}
            </button>
            <button className="btn-ghost btn-sm" onClick={() => setEditing(t)}>
              <Icon name="edit" />
            </button>
            <button className="btn-ghost btn-sm" onClick={() => remove(t)} style={{ color: SIG.red }}>
              <Icon name="trash" />
            </button>
          </div>
        </div>
      ))}

      {editing !== null && (
        <TaskTemplateEditor
          projectId={projectId}
          template={editing.id ? editing : null}
          members={members}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
    </div>
  );
}
