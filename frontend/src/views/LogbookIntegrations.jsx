import { useState, useEffect } from "react";
import { apiFetch } from "../App";
import { tr } from "../i18n";
import Icon from "../components/Icon";
import { SIG, tint } from "../signals";

const SEVERITIES = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "critical", label: "Critical" },
];

export default function LogbookIntegrations() {
  const [tab, setTab] = useState("logbook"); // "logbook" | "webhook"
  return (
    <div style={{ padding: 24, maxWidth: 920, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>{tr("Integrations")}</h1>
      </div>
      <p style={{ fontSize: 13, color: "var(--text-muted)", margin: "4px 0 16px" }}>
        {tr("3rd-party systems automation rules can push to.")}
      </p>
      <div style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--border-soft)", marginBottom: 20 }}>
        {[["logbook", tr("Logbook")], ["webhook", tr("Webhooks")]].map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)}
            style={{
              padding: "8px 14px", border: "none", background: "none", cursor: "pointer",
              fontSize: 13, fontWeight: 600, color: tab === key ? SIG.blue : "var(--text-muted)",
              borderBottom: tab === key ? `2px solid ${SIG.blue}` : "2px solid transparent",
            }}>
            {label}
          </button>
        ))}
      </div>
      {tab === "logbook" ? <LogbookTab /> : <WebhookTab />}
    </div>
  );
}

function LogbookTab() {
  const [rows, setRows] = useState(null);
  const [editing, setEditing] = useState(null);   // null = closed, {} = new, {...} = editing
  const [testResult, setTestResult] = useState({}); // { [id]: {ok, status, detail/data} }
  const [testing, setTesting] = useState(null);     // id currently being tested

  const load = () => {
    apiFetch("/admin/logbook-integrations").then(setRows).catch(() => setRows([]));
  };

  useEffect(load, []);

  const remove = async (row) => {
    if (!confirm(tr('Delete integration "{name}"? Any automation rules using it will start failing.', { name: row.display_name }))) return;
    await apiFetch(`/admin/logbook-integrations/${row.id}`, { method: "DELETE" });
    setRows(rs => rs.filter(r => r.id !== row.id));
  };

  const test = async (row) => {
    setTesting(row.id);
    try {
      const res = await apiFetch(`/admin/logbook-integrations/${row.id}/test`, { method: "POST" });
      setTestResult(t => ({ ...t, [row.id]: res }));
    } catch (e) {
      setTestResult(t => ({ ...t, [row.id]: { ok: false, detail: String(e) } }));
    } finally {
      setTesting(null);
    }
  };

  if (!rows) {
    return <div style={{ color: "var(--text-muted)" }}>{tr("Loading…")}</div>;
  }

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
        <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>
          {tr("Logbook instances automation rules can push records to.")}
        </p>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
          <Icon name="plus" size={14} /> {tr("New integration")}
        </button>
      </div>

      {rows.length === 0 ? (
        <div style={{
          textAlign: "center", padding: "48px 20px", color: "var(--text-muted)",
          border: "1px dashed var(--border-soft)", borderRadius: "var(--radius-lg)",
        }}>
          <Icon name="link" size={28} style={{ marginBottom: 10, opacity: 0.5 }} />
          <div>{tr("No logbook integrations configured yet.")}</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rows.map(row => {
            const result = testResult[row.id];
            return (
              <div key={row.id} style={{
                border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)",
                background: "var(--bg-surface)", overflow: "hidden",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" }}>
                  <span style={{
                    width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                    background: row.enabled ? SIG.green : "var(--border-soft)",
                  }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{row.display_name}</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      {row.base_url} · {tr("logbook")} {row.logbook_id} · {tr("key ending in")} …{row.api_key_last4}
                    </div>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => test(row)} disabled={testing === row.id}>
                    <Icon name="check-circle" size={13} /> {testing === row.id ? tr("Testing…") : tr("Test connection")}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(row)} aria-label={tr("Edit")}>
                    <Icon name="edit" size={13} />
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(row)} aria-label={tr("Delete")}>
                    <Icon name="trash" size={13} />
                  </button>
                </div>

                {result && (
                  <div style={{
                    borderTop: "1px solid var(--border-soft)", padding: "8px 16px", fontSize: 12,
                    background: "var(--bg-base)", color: result.ok ? SIG.green : SIG.red,
                  }}>
                    {result.ok
                      ? tr("Connected — key and logbook are valid.")
                      : tr("Failed ({status}): {detail}", { status: result.status ?? "?", detail: result.detail || "" })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing !== null && (
        <IntegrationEditor
          row={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setRows(rs => editing.id ? rs.map(r => r.id === saved.id ? saved : r) : [...rs, saved]);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function IntegrationEditor({ row, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: row?.name || "",
    display_name: row?.display_name || "",
    base_url: row?.base_url || "",
    api_key: "",  // always blank — never pre-filled with the real key
    logbook_id: row?.logbook_id || "",
    default_event_type: row?.default_event_type || "",
    default_severity: row?.default_severity || "",
    priority_map: row?.priority_map || {},
    enabled: row?.enabled ?? true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const set = (patch) => setForm(f => ({ ...f, ...patch }));

  const save = async () => {
    setError(null);
    if (!form.name || !form.display_name || !form.base_url || !form.logbook_id) {
      setError(tr("Name, display name, base URL and logbook id are required."));
      return;
    }
    if (!row && !form.api_key) {
      setError(tr("API key is required when creating a new integration."));
      return;
    }
    setSaving(true);
    try {
      const payload = { ...form, api_key: form.api_key || undefined };
      const saved = row
        ? await apiFetch(`/admin/logbook-integrations/${row.id}`, { method: "PUT", body: JSON.stringify(payload) })
        : await apiFetch("/admin/logbook-integrations", { method: "POST", body: JSON.stringify(payload) });
      onSaved(saved);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 480 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{row ? tr("Edit integration") : tr("New integration")}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Close")}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="form-group">
            <label className="form-label">{tr("Internal name (slug)")}</label>
            <input className="input" value={form.name} onChange={e => set({ name: e.target.value })}
              placeholder="zabbix" />
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
              {tr("Must match the \"name\" in this integration's entry in the Logbook app's own config.yaml — don't change this later without renaming it there too.")}
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">{tr("Display name")}</label>
            <input className="input" value={form.display_name} onChange={e => set({ display_name: e.target.value })}
              placeholder="Zabbix" />
          </div>
          <div className="form-group">
            <label className="form-label">{tr("Base URL")}</label>
            <input className="input" value={form.base_url} onChange={e => set({ base_url: e.target.value })}
              placeholder="http://logbook.example" />
          </div>
          <div className="form-group">
            <label className="form-label">{tr("Logbook id (UUID)")}</label>
            <input className="input" value={form.logbook_id} onChange={e => set({ logbook_id: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">{tr("API key")}</label>
            <input className="input" type="password" value={form.api_key} onChange={e => set({ api_key: e.target.value })}
              placeholder={row ? tr("Leave blank to keep the current key ({last4})", { last4: "…" + (row.api_key_last4 || "") }) : ""} />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{tr("Default event type (optional)")}</label>
              <input className="input" value={form.default_event_type} onChange={e => set({ default_event_type: e.target.value })}
                placeholder={tr("leave blank if the Logbook side sets one")} />
            </div>
            <div className="form-group" style={{ flex: 1 }}>
              <label className="form-label">{tr("Default severity (optional)")}</label>
              <select className="input" value={form.default_severity} onChange={e => set({ default_severity: e.target.value })}>
                <option value="">{tr("None")}</option>
                {SEVERITIES.map(s => <option key={s.value} value={s.value}>{tr(s.label)}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">{tr("Priority mapping (optional)")}</label>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              {tr("Translate Kairos's priority terms into severities this logbook expects — e.g. if it calls its top level \"urgent\" instead of \"critical\". Used automatically unless a rule explicitly overrides severity. Leave a row blank to send that Kairos priority unchanged.")}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {["low", "medium", "high", "critical"].map(p => (
                <div key={p} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontSize: 12, width: 56, flexShrink: 0 }}>{tr(p)}</span>
                  <input className="input" style={{ flex: 1 }} value={form.priority_map[p] || ""}
                    placeholder={p}
                    onChange={e => {
                      const next = { ...form.priority_map };
                      if (e.target.value) next[p] = e.target.value; else delete next[p];
                      set({ priority_map: next });
                    }} />
                </div>
              ))}
            </div>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={form.enabled} onChange={e => set({ enabled: e.target.checked })} />
            {tr("Enabled")}
          </label>
          {error && <div style={{ fontSize: 12, color: SIG.red }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? tr("Saving…") : tr("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Webhook integrations — connection (url/method/headers) and the JSON
// body's shape are both built here from structured rows; nobody ever
// types raw JSON, the backend is the only thing that ever serializes it.
// ---------------------------------------------------------------------------

function WebhookTab() {
  const [rows, setRows] = useState(null);
  const [editing, setEditing] = useState(null);
  const [testResult, setTestResult] = useState({});
  const [testing, setTesting] = useState(null);

  const load = () => {
    apiFetch("/admin/webhook-integrations").then(setRows).catch(() => setRows([]));
  };

  useEffect(load, []);

  const remove = async (row) => {
    if (!confirm(tr('Delete webhook "{name}"? Any automation rules using it will start failing.', { name: row.display_name }))) return;
    await apiFetch(`/admin/webhook-integrations/${row.id}`, { method: "DELETE" });
    setRows(rs => rs.filter(r => r.id !== row.id));
  };

  const test = async (row) => {
    if (!confirm(tr('This sends a REAL request to {url} with sample test data — not a dry run. Continue?', { url: row.url }))) return;
    setTesting(row.id);
    try {
      const res = await apiFetch(`/admin/webhook-integrations/${row.id}/test`, { method: "POST" });
      setTestResult(t => ({ ...t, [row.id]: res }));
    } catch (e) {
      setTestResult(t => ({ ...t, [row.id]: { ok: false, detail: String(e) } }));
    } finally {
      setTesting(null);
    }
  };

  if (!rows) {
    return <div style={{ color: "var(--text-muted)" }}>{tr("Loading…")}</div>;
  }

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 16 }}>
        <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0 }}>
          {tr("Generic outbound webhooks the \"Call a webhook\" automation action can fire.")}
        </p>
        <div style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
          <Icon name="plus" size={14} /> {tr("New webhook")}
        </button>
      </div>

      {rows.length === 0 ? (
        <div style={{
          textAlign: "center", padding: "48px 20px", color: "var(--text-muted)",
          border: "1px dashed var(--border-soft)", borderRadius: "var(--radius-lg)",
        }}>
          <Icon name="link" size={28} style={{ marginBottom: 10, opacity: 0.5 }} />
          <div>{tr("No webhooks configured yet.")}</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {rows.map(row => {
            const result = testResult[row.id];
            return (
              <div key={row.id} style={{
                border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)",
                background: "var(--bg-surface)", overflow: "hidden",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px" }}>
                  <span style={{
                    width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                    background: row.enabled ? SIG.green : "var(--border-soft)",
                  }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{row.display_name}</div>
                    <div style={{ fontSize: 12, color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {row.method} {row.url}
                    </div>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => test(row)} disabled={testing === row.id}>
                    <Icon name="check-circle" size={13} /> {testing === row.id ? tr("Sending…") : tr("Send test payload")}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(row)} aria-label={tr("Edit")}>
                    <Icon name="edit" size={13} />
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(row)} aria-label={tr("Delete")}>
                    <Icon name="trash" size={13} />
                  </button>
                </div>

                {result && (
                  <div style={{
                    borderTop: "1px solid var(--border-soft)", padding: "8px 16px", fontSize: 12,
                    background: "var(--bg-base)", color: result.ok ? SIG.green : SIG.red,
                  }}>
                    {result.ok
                      ? tr("Sent — responded with status {status}.", { status: result.status })
                      : tr("Failed: {detail}", { detail: result.detail || "" })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing !== null && (
        <WebhookIntegrationEditor
          row={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            setRows(rs => editing.id ? rs.map(r => r.id === saved.id ? saved : r) : [...rs, saved]);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

// Repeatable key/value rows — used for both headers (key/value) and body
// fields (key/value_template). This is the entire reason no one has to
// type JSON: the shape is built row by row, the backend assembles it.
function KeyValueRows({ rows, onChange, keyPlaceholder, valuePlaceholder, valueHint, addLabel, valueField }) {
  // valueField picks the row shape: "value" for headers, "value_template"
  // for body fields — fixed per call site, so a freshly added row always
  // has exactly the one value key this field expects, never both.
  const update = (i, patch) => {
    const copy = rows.slice();
    copy[i] = { ...copy[i], ...patch };
    onChange(copy);
  };
  const removeRow = (i) => onChange(rows.filter((_, idx) => idx !== i));
  const addRow = () => onChange([...rows, { key: "", [valueField]: "" }]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.map((row, i) => (
        <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input className="input" style={{ flex: 1 }} placeholder={keyPlaceholder}
            value={row.key || ""} onChange={e => update(i, { key: e.target.value })} />
          <input className="input" style={{ flex: 2 }} placeholder={valuePlaceholder}
            value={row[valueField] || ""}
            onChange={e => update(i, { [valueField]: e.target.value })} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeRow(i)} aria-label={tr("Remove row")}>
            <Icon name="trash" size={13} />
          </button>
        </div>
      ))}
      {valueHint}
      <button type="button" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={addRow}>
        <Icon name="plus" size={13} /> {addLabel}
      </button>
    </div>
  );
}

function WebhookIntegrationEditor({ row, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: row?.name || "",
    display_name: row?.display_name || "",
    url: row?.url || "",
    method: row?.method || "POST",
    headers: row?.headers || [],           // [{key, value}]
    body_fields: row?.body_fields || [{ key: "message", value_template: "{{task.title}}" }],
    priority_map: row?.priority_map || {},
    enabled: row?.enabled ?? true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [vars, setVars] = useState([]);

  useEffect(() => {
    apiFetch("/automations/meta").then(m => setVars(m.template_variables || [])).catch(() => {});
  }, []);

  const set = (patch) => setForm(f => ({ ...f, ...patch }));

  const save = async () => {
    setError(null);
    if (!form.name || !form.display_name || !form.url) {
      setError(tr("Name, display name and URL are required."));
      return;
    }
    setSaving(true);
    try {
      const payload = { ...form, headers: form.headers.filter(h => h.key) };
      const saved = row
        ? await apiFetch(`/admin/webhook-integrations/${row.id}`, { method: "PUT", body: JSON.stringify(payload) })
        : await apiFetch("/admin/webhook-integrations", { method: "POST", body: JSON.stringify(payload) });
      onSaved(saved);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{row ? tr("Edit webhook") : tr("New webhook")}</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Close")}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="form-group">
            <label className="form-label">{tr("Internal name (slug)")}</label>
            <input className="input" value={form.name} onChange={e => set({ name: e.target.value })}
              placeholder="slack-ops-channel" />
          </div>
          <div className="form-group">
            <label className="form-label">{tr("Display name")}</label>
            <input className="input" value={form.display_name} onChange={e => set({ display_name: e.target.value })}
              placeholder="Ops Slack channel" />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <select className="input" style={{ width: 110 }} value={form.method} onChange={e => set({ method: e.target.value })}>
              {["POST", "GET", "PUT", "PATCH"].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <input className="input" style={{ flex: 1 }} placeholder="https://…" value={form.url}
              onChange={e => set({ url: e.target.value })} />
          </div>

          <div className="form-group">
            <label className="form-label">{tr("Headers (optional)")}</label>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              {tr("E.g. X-API-Key, Authorization. Content-Type: application/json is added automatically unless you override it here.")}
            </div>
            <KeyValueRows rows={form.headers} onChange={headers => set({ headers })}
              valueField="value"
              keyPlaceholder={tr("Header name")} valuePlaceholder={tr("Value")}
              addLabel={tr("Add header")} />
          </div>

          <div className="form-group">
            <label className="form-label">{tr("Body fields")}</label>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              {tr("Each row becomes one field in the JSON body sent — you build the shape here, the actual JSON is always generated for you.")}
            </div>
            <KeyValueRows rows={form.body_fields} onChange={body_fields => set({ body_fields })}
              valueField="value_template"
              keyPlaceholder={tr("Field name, e.g. message")} valuePlaceholder={tr("Value — you can use {{task.title}}, etc.")}
              addLabel={tr("Add body field")}
              valueHint={vars.length > 0 && (
                <details style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  <summary style={{ cursor: "pointer" }}>{tr("Available variables")}</summary>
                  <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 2 }}>
                    {vars.map(v => (
                      <div key={v.token}><code>{v.token}</code> — {tr(v.description)}</div>
                    ))}
                  </div>
                </details>
              )} />
          </div>

          <div className="form-group">
            <label className="form-label">{tr("Priority mapping (optional)")}</label>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
              {tr("Translate Kairos's priority terms for {{task.mapped_priority}} in a body field above — e.g. if the receiving system calls its top level \"urgent\" instead of \"critical\". Leave a row blank to pass that priority through unchanged.")}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {["low", "medium", "high", "critical"].map(p => (
                <div key={p} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ fontSize: 12, width: 56, flexShrink: 0 }}>{tr(p)}</span>
                  <input className="input" style={{ flex: 1 }} value={form.priority_map[p] || ""}
                    placeholder={p}
                    onChange={e => {
                      const next = { ...form.priority_map };
                      if (e.target.value) next[p] = e.target.value; else delete next[p];
                      set({ priority_map: next });
                    }} />
                </div>
              ))}
            </div>
          </div>

          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={form.enabled} onChange={e => set({ enabled: e.target.checked })} />
            {tr("Enabled")}
          </label>
          {error && <div style={{ fontSize: 12, color: SIG.red }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? tr("Saving…") : tr("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}
