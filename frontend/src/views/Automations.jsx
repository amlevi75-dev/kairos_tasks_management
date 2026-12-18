import { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "../components/Icon";
import { SIG, tint } from "../signals";
import RuleEditor from "../components/RuleEditor";

export default function Automations() {
  const [meta, setMeta] = useState(null);
  const [rules, setRules] = useState(null);
  const [editing, setEditing] = useState(null);   // null = closed, {} = new, {...} = editing
  const [expanded, setExpanded] = useState(null);  // rule id whose run history is open
  const [runs, setRuns] = useState({});

  const load = () => {
    apiFetch("/automations").then(setRules).catch(() => setRules([]));
  };

  useEffect(() => {
    apiFetch("/automations/meta").then(setMeta).catch(() => {});
    load();
  }, []);

  const toggle = async (rule) => {
    const res = await apiFetch(`/automations/${rule.id}/toggle`, { method: "PATCH" });
    setRules(rs => rs.map(r => r.id === rule.id ? { ...r, enabled: res.enabled } : r));
  };

  const remove = async (rule) => {
    if (!confirm(tr('Delete rule "{name}"?', { name: rule.name }))) return;
    await apiFetch(`/automations/${rule.id}`, { method: "DELETE" });
    setRules(rs => rs.filter(r => r.id !== rule.id));
  };

  const toggleHistory = async (rule) => {
    if (expanded === rule.id) { setExpanded(null); return; }
    setExpanded(rule.id);
    if (!runs[rule.id]) {
      const data = await apiFetch(`/automations/${rule.id}/runs`);
      setRuns(r => ({ ...r, [rule.id]: data }));
    }
  };

  if (!meta || !rules) {
    return <div style={{ padding: 24, color: "var(--text-muted)" }}>{tr("Loading…")}</div>;
  }

  return (
    <div style={{ padding: 24, maxWidth: 920, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>{tr("Automations")}</h1>
          <p style={{ fontSize: 13, color: "var(--text-muted)", margin: "4px 0 0" }}>
            {tr("Rules that run automatically when something happens to a task.")}
          </p>
        </div>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
          <Icon name="plus" size={14} /> {tr("New rule")}
        </button>
      </div>

      {rules.length === 0 ? (
        <div style={{
          textAlign: "center", padding: "48px 20px", color: "var(--text-muted)",
          border: "1px dashed var(--border-soft)", borderRadius: "var(--radius-lg)",
        }}>
          <Icon name="settings" size={28} style={{ marginBottom: 10, opacity: 0.5 }} />
          <div>{tr("No automation rules yet.")}</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rules.map(rule => (
            <div key={rule.id} style={{
              border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)",
              background: "var(--bg-surface)", overflow: "hidden",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" }}>
                <button type="button" onClick={() => toggle(rule)}
                  aria-label={rule.enabled ? tr("Disable rule") : tr("Enable rule")}
                  style={{
                    width: 34, height: 20, borderRadius: 10, border: "none", cursor: "pointer", position: "relative",
                    background: rule.enabled ? SIG.green : "var(--border-soft)", flexShrink: 0, transition: "background .15s",
                  }}>
                  <span style={{
                    position: "absolute", top: 2, insetInlineStart: rule.enabled ? 16 : 2,
                    width: 16, height: 16, borderRadius: "50%", background: "#fff", transition: "inset-inline-start .15s",
                  }} />
                </button>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{rule.name}</div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    {tr(meta.triggers[rule.trigger_event]?.label || rule.trigger_event)}
                    {rule.project_id && meta.projects && (
                      " · " + (meta.projects.find(p => p.value === rule.project_id)?.label || "")
                    )}
                    {rule.dry_run && (
                      <span style={{ marginInlineStart: 8, padding: "1px 6px", borderRadius: 4, fontSize: 11,
                        background: tint(SIG.amber, 16), color: SIG.amber }}>{tr("Dry run")}</span>
                    )}
                  </div>
                </div>

                <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleHistory(rule)}>
                  <Icon name="chevron-down" size={13} style={expanded === rule.id ? { transform: "rotate(180deg)" } : undefined} />
                  {tr("History")}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(rule)} aria-label={tr("Edit rule")}>
                  <Icon name="edit" size={13} />
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(rule)} aria-label={tr("Delete rule")}>
                  <Icon name="trash" size={13} />
                </button>
              </div>

              {expanded === rule.id && (
                <div style={{ borderTop: "1px solid var(--border-soft)", padding: "10px 16px", background: "var(--bg-base)" }}>
                  {!runs[rule.id] ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{tr("Loading…")}</div>
                  ) : runs[rule.id].length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{tr("No runs yet.")}</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {runs[rule.id].map(run => (
                        <RunRow key={run.id} run={run} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {editing !== null && (
        <RuleEditor
          rule={editing.id ? editing : null}
          meta={meta}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setRules(rs => editing.id ? rs.map(r => r.id === saved.id ? saved : r) : [...rs, saved]);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

const STATUS_DOT = {
  success: SIG.green, failed: SIG.red, dead: SIG.red, running: SIG.blue,
  pending: SIG.slate, not_matched: SIG.slate, skipped_dry_run: SIG.amber,
};

function RunRow({ run }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: STATUS_DOT[run.status] || SIG.slate, flexShrink: 0 }} />
      <span style={{ color: "var(--text-muted)", width: 140, flexShrink: 0 }}>
        {new Date(run.started_at).toLocaleString()}
      </span>
      <span>{tr(run.status)}</span>
      {run.task_id && <span style={{ color: "var(--text-muted)" }}>· {tr("task")} #{run.task_id}</span>}
      {run.error && <span style={{ color: SIG.red }}>· {run.error}</span>}
    </div>
  );
}
