import React, { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "./Icon";
import { SIG, tint } from "../signals";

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
  const [error, setError] = useState("");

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
    setError("");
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
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 560 }} role="dialog" aria-modal="true">
        <div className="modal-header">
          <h2 className="modal-title">{isEdit ? tr("Edit template") : tr("New task template")}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={tr("Close")}><Icon name="x" size={16} /></button>
        </div>

        <div className="modal-body">
          {error && (
            <div style={{ color: SIG.red, fontSize: 13, background: tint(SIG.red, 10), padding: "8px 12px", borderRadius: 6, marginBottom: 12 }}>
              {error}
            </div>
          )}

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
              {tr("Use {{date}} to insert today's date (dd-mm-yyyy)")}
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
                {(members || []).map((m) => <option key={m.id} value={m.id}>{m.display_name || m.name}</option>)}
              </select>
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{tr("Priority")}</label>
              <select className="input" value={form.default_priority || ""}
                      onChange={(e) => setForm({ ...form, default_priority: e.target.value || null })}>
                <option value="">{tr("None")}</option>
                <option value="low">{tr("Low")}</option>
                <option value="medium">{tr("Medium")}</option>
                <option value="high">{tr("High")}</option>
                <option value="critical">{tr("Critical")}</option>
              </select>
            </div>
          </div>

          {categories && categories.length > 0 && (
            <div className="form-group">
              <label className="form-label">{tr("Category")}</label>
              <select className="input" value={form.default_category_id || ""}
                      onChange={(e) => setForm({ ...form, default_category_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">{tr("None")}</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}

          <div className="form-group">
            <label className="form-label">{tr("Due (days after creation)")}</label>
            <input className="input" type="number" min={0} style={{ width: 120 }}
                   value={form.due_offset_days ?? ""}
                   onChange={(e) => setForm({ ...form, due_offset_days: e.target.value ? Number(e.target.value) : null })} />
          </div>

          <div style={{ borderTop: "1px solid var(--border)", margin: "16px 0", paddingTop: 14 }}>
            <label className="form-label">{tr("Schedule")}</label>
            <div style={{ display: "flex", gap: 8, margin: "8px 0 12px" }}>
              {["daily", "weekly", "monthly"].map((s) => (
                <button
                  key={s}
                  type="button"
                  className="btn btn-sm"
                  style={{
                    background: form.schedule_type === s ? tint(SIG.blue, 14) : "var(--bg-elevated)",
                    border: `1px solid ${form.schedule_type === s ? SIG.blue : "var(--border)"}`,
                    color: form.schedule_type === s ? "var(--accent-text)" : "var(--text-primary)",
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
                    type="button"
                    className="btn btn-sm"
                    style={{
                      background: (form.days_of_week || []).includes(idx) ? tint(SIG.blue, 14) : "var(--bg-elevated)",
                      border: `1px solid ${(form.days_of_week || []).includes(idx) ? SIG.blue : "var(--border)"}`,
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

          <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14 }}>
            <input type="checkbox" checked={form.enabled}
                   onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            {tr("Enabled")}
          </label>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "12px 24px 20px" }}>
          <button className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button className="btn btn-primary" disabled={saving || !form.name || !form.title_template} onClick={save}>
            {saving ? tr("Saving…") : tr("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}
