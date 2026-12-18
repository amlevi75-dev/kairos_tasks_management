import { useState } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "./Icon";
import ConditionBuilder from "./ConditionBuilder";
import ActionBuilder from "./ActionBuilder";

const EMPTY_GROUP = { op: "AND", conditions: [] };

// Modal for creating/editing one automation rule. `rule` is null for "new",
// or an existing rule object for edit. `meta` is the /api/automations/meta
// payload (passed down from Automations.jsx so it's only fetched once).
export default function RuleEditor({ rule, meta, onClose, onSaved }) {
  const [form, setForm] = useState(() => rule ? {
    ...rule,
  } : {
    // Non-admins can't create a global (project_id null) rule — meta.projects
    // is already filtered server-side to just the projects they own, so
    // defaulting to the first one keeps the form valid without the user
    // having to notice and pick it themselves.
    name: "",
    project_id: meta.is_admin ? null : (meta.projects || [])[0]?.value ?? null,
    trigger_event: Object.keys(meta.triggers)[0],
    conditions: EMPTY_GROUP, enabled: true, dry_run: false, priority: 100, actions: [],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [testResult, setTestResult] = useState(null);
  const [testJson, setTestJson] = useState('{\n  "status": "open",\n  "priority": "high"\n}');

  const set = (patch) => setForm(f => ({ ...f, ...patch }));

  const save = async () => {
    if (!form.name.trim()) { setError(tr("Give this rule a name")); return; }
    if (form.actions.length === 0) { setError(tr("Add at least one action")); return; }
    setSaving(true); setError("");
    try {
      const saved = rule
        ? await apiFetch(`/automations/${rule.id}`, { method: "PUT", body: JSON.stringify(form) })
        : await apiFetch("/automations", { method: "POST", body: JSON.stringify(form) });
      onSaved(saved);
    } catch (e) {
      setError(e.message || tr("Could not save this rule"));
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    let sample;
    try { sample = JSON.parse(testJson); }
    catch { setTestResult({ error: tr("That's not valid JSON") }); return; }
    try {
      const res = await apiFetch("/automations/test", {
        method: "POST", body: JSON.stringify({ conditions: form.conditions, sample_task: sample }),
      });
      setTestResult(res);
    } catch (e) {
      setTestResult({ error: e.message });
    }
  };

  return (
    <div style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex",
      alignItems: "center", justifyContent: "center", zIndex: 100, padding: 20,
    }} onClick={onClose}>
      <div style={{
        background: "var(--bg-surface)", borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow)",
        width: "100%", maxWidth: 720, maxHeight: "90vh", overflow: "auto", padding: 24,
      }} onClick={e => e.stopPropagation()}>

        <div style={{ display: "flex", alignItems: "center", marginBottom: 18 }}>
          <h2 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>
            {rule ? tr("Edit rule") : tr("New automation rule")}
          </h2>
          <div style={{ flex: 1 }} />
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm" aria-label={tr("Close")}>
            <Icon name="x" size={16} />
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="form-group">
            <label className="form-label">{tr("Name")}</label>
            <input className="input" value={form.name} onChange={e => set({ name: e.target.value })}
              placeholder={tr("e.g. Notify on critical bugs")} />
          </div>

          <div style={{ display: "flex", gap: 12 }}>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{tr("When")}</label>
              <select className="input" value={form.trigger_event}
                onChange={e => set({ trigger_event: e.target.value })}>
                {Object.entries(meta.triggers).map(([key, def]) => (
                  <option key={key} value={key}>{tr(def.label)}</option>
                ))}
              </select>
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{tr("Project")}</label>
              <select className="input" value={form.project_id ?? ""}
                onChange={e => set({ project_id: e.target.value ? Number(e.target.value) : null })}>
                {meta.is_admin && <option value="">{tr("All projects")}</option>}
                {(meta.projects || []).map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="form-label" style={{ marginBottom: 6, display: "block" }}>{tr("If")}</label>
            <ConditionBuilder node={form.conditions} meta={meta} onChange={c => set({ conditions: c })} />
          </div>

          <div>
            <label className="form-label" style={{ marginBottom: 6, display: "block" }}>{tr("Then")}</label>
            <ActionBuilder actions={form.actions} meta={meta} onChange={a => set({ actions: a })} />
          </div>

          <div style={{ display: "flex", gap: 20, alignItems: "center" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={form.enabled} onChange={e => set({ enabled: e.target.checked })} />
              {tr("Enabled")}
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={form.dry_run} onChange={e => set({ dry_run: e.target.checked })} />
              {tr("Dry run (log matches, don't actually run actions)")}
            </label>
          </div>

          {/* Test panel */}
          <details style={{ border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)", padding: 12 }}>
            <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>{tr("Test this rule's conditions")}</summary>
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              <textarea className="input" rows={5} style={{ fontFamily: "monospace", fontSize: 12 }}
                value={testJson} onChange={e => setTestJson(e.target.value)} />
              <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={runTest}>
                <Icon name="check" size={13} /> {tr("Run test")}
              </button>
              {testResult && (
                testResult.error
                  ? <div style={{ fontSize: 13, color: "var(--danger, #ef4444)" }}>{testResult.error}</div>
                  : <div style={{ fontSize: 13, fontWeight: 600, color: testResult.matched ? "#22c55e" : "var(--text-muted)" }}>
                      {testResult.matched ? tr("✓ Matches — actions would run") : tr("✕ Does not match")}
                    </div>
              )}
            </div>
          </details>

          {error && <div style={{ fontSize: 13, color: "var(--danger, #ef4444)" }}>{error}</div>}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? tr("Saving…") : tr("Save rule")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
