import React, { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "./Icon";
import { SIG } from "../signals";

const DAY_LABELS = [
  tr("Mon"), tr("Tue"), tr("Wed"), tr("Thu"), tr("Fri"), tr("Sat"), tr("Sun"),
];

const EMPTY = {
  name: "",
  title_template: "",
  description: "",
  default_assignee_id: null,
  default_priority: "",
  default_category_id: null,
  due_offset_days: null,
  schedule_type: "daily",
  time_of_day: "09:00",
  days_of_week: [],
  day_of_month: 1,
  enabled: true,
};

export default function TaskTemplateEditor({ projectId, template, members, categories, onClose, onSaved }) {
  const [form, setForm] = useState(template ? { ...EMPTY, ...template } : EMPTY);
  const [preview, setPreview] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const isEdit = Boolean(template && template.id);

  useEffect(() => {
    const t = setTimeout(() => void loadPreview(), 300); // debounce while user is picking days/time
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.schedule_type, form.time_of_day, JSON.stringify(form.days_of_week), form.day_of_month]);

  async function loadPreview() {
    try {
      const res = await apiFetch(`/projects/${projectId}/task-templates/preview`, {
        method: "POST",
        body: JSON.stringify({
          schedule_type: form.schedule_type,
          time_of_day: form.time_of_day,
          days_of_week: form.schedule_type === "weekly" ? form.days_of_week : null,
          day_of_month: form.schedule_type === "monthly" ? form.day_of_month : null,
        }),
      });
      setPreview(res.next_runs || []);
    } catch {
      setPreview([]);
    }
  }

  function toggleDay(idx) {
    setForm((f) => {
      const set = new Set(f.days_of_week || []);
      set.has(idx) ? set.delete(idx) : set.add(idx);
      return { ...f, days_of_week: [...set].sort() };
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const path = isEdit
        ? `/projects/${projectId}/task-templates/${template.id}`
        : `/projects/${projectId}/task-templates`;
      await apiFetch(path, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(form) });
      onSaved();
    } catch (e) {
      setError(e.message || tr("Could not save template"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={overlayStyle}>
      <div style={panelStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h3 style={{ margin: 0 }}>{isEdit ? tr("Edit template") : tr("New task template")}</h3>
          <button className="btn-ghost btn-sm" onClick={onClose}><Icon name="x" /></button>
        </div>

        {error && <div style={{ color: SIG.red, marginBottom: 12 }}>{error}</div>}

        <div className="form-group">
          <label className="form-label">{tr("Template name")}</label>
          <input className="input" value={form.name}
                 onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>

        <div className="form-group">
          <label className="form-label">{tr("Task title")}</label>
          <input className="input" value={form.title_template}
                 placeholder={tr("e.g. Daily backup check — {{date}}")}
                 onChange={(e) => setForm({ ...form, title_template: e.target.value })} />
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
            {tr("Use {{date}} to insert today's date")}
          </div>
        </div>

        <div className="form-group">
          <label className="form-label">{tr("Description")}</label>
          <textarea className="input" rows={3} value={form.description || ""}
                    onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>

        <div style={{ display: "flex", gap: 12 }}>
          <div className="form-group" style={{ flex: 1 }}>
            <label className="form-label">{tr("Default assignee")}</label>
            <select className="input" value={form.default_assignee_id || ""}
                    onChange={(e) => setForm({ ...form, default_assignee_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">{tr("Unassigned")}</option>
              {(members || []).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ flex: 1 }}>
            <label className="form-label">{tr("Due Date")}</label>
            <input className="input" type="number" min={0} placeholder={tr("days after creation")}
                   value={form.due_offset_days ?? ""}
                   onChange={(e) => setForm({ ...form, due_offset_days: e.target.value ? Number(e.target.value) : null })} />
          </div>
        </div>

        <div style={{ borderTop: "1px solid var(--border-soft)", margin: "16px 0", paddingTop: 16 }}>
          <label className="form-label">{tr("Schedule")}</label>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            {["daily", "weekly", "monthly"].map((s) => (
              <button
                key={s}
                className="btn btn-sm"
                style={{
                  background: form.schedule_type === s ? tint(SIG.blue, 12) : "var(--bg-surface)",
                  border: `1px solid ${form.schedule_type === s ? SIG.blue : "var(--border-soft)"}`,
                }}
                onClick={() => setForm({ ...form, schedule_type: s })}
              >
                {s === "daily" ? tr("Daily") : s === "weekly" ? tr("Weekly") : tr("Monthly")}
              </button>
            ))}
          </div>

          {form.schedule_type === "weekly" && (
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {DAY_LABELS.map((label, idx) => (
                <button
                  key={idx}
                  className="btn btn-sm"
                  style={{
                    background: (form.days_of_week || []).includes(idx) ? tint(SIG.blue, 12) : "var(--bg-surface)",
                    border: `1px solid ${(form.days_of_week || []).includes(idx) ? SIG.blue : "var(--border-soft)"}`,
                    minWidth: 40,
                  }}
                  onClick={() => toggleDay(idx)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {form.schedule_type === "monthly" && (
            <div className="form-group">
              <label className="form-label">{tr("Day of month")}</label>
              <input className="input" type="number" min={1} max={28} style={{ width: 100 }}
                     value={form.day_of_month}
                     onChange={(e) => setForm({ ...form, day_of_month: Number(e.target.value) })} />
            </div>
          )}

          <div className="form-group">
            <label className="form-label">{tr("Time of day")}</label>
            <input className="input" type="time" style={{ width: 140 }}
                   value={form.time_of_day}
                   onChange={(e) => setForm({ ...form, time_of_day: e.target.value })} />
          </div>

          {preview.length > 0 && (
            <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 8 }}>
              {tr("Next occurrences:")}{" "}
              {preview.map((p) => new Date(p).toLocaleString()).join(" · ")}
            </div>
          )}
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
          <input type="checkbox" checked={form.enabled}
                 onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          {tr("Enabled")}
        </label>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button className="btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn-primary" disabled={saving || !form.name || !form.title_template} onClick={save}>
            {saving ? tr("Saving...") : tr("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}

function tint(color, pct = 12) {
  return `color-mix(in srgb, ${color} ${pct}%, transparent)`;
}

const overlayStyle = {
  position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)",
  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000,
};

const panelStyle = {
  background: "var(--bg-base)", border: "1px solid var(--border-soft)",
  borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow)",
  width: 520, maxHeight: "85vh", overflowY: "auto", padding: 24,
};
