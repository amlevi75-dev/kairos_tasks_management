import { useState } from "react";
import { tr } from "../i18n";
import Icon from "./Icon";
import { SIG, tint } from "../signals";

const ACTION_ICON = {
  create_task: "plus",
  send_email: "bell",
  set_status: "check-circle",
  set_priority: "chart",
  assign_to: "user",
  add_comment: "message",
  send_notification: "bell",
  create_subtask: "subtasks",
  move_to_project: "board",
  call_webhook: "link",
  post_logbook_event: "link",
};

// Ordered list of action cards. `actions` is an array of {order, action_type,
// config}. `meta` is the /api/automations/meta payload.
export default function ActionBuilder({ actions, meta, onChange }) {
  const setAction = (i, next) => {
    const copy = actions.slice();
    copy[i] = next;
    onChange(copy);
  };
  const removeAction = (i) => {
    const copy = actions.slice();
    copy.splice(i, 1);
    onChange(copy.map((a, idx) => ({ ...a, order: idx })));
  };
  const addAction = () => {
    const firstType = Object.keys(meta.action_types)[0];
    onChange([...actions, { order: actions.length, action_type: firstType, config: {} }]);
  };
  const move = (i, dir) => {
    const j = i + dir;
    if (j < 0 || j >= actions.length) return;
    const copy = actions.slice();
    [copy[i], copy[j]] = [copy[j], copy[i]];
    onChange(copy.map((a, idx) => ({ ...a, order: idx })));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {actions.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--text-muted)", fontStyle: "italic" }}>
          {tr("No actions yet — add at least one for this rule to do anything.")}
        </div>
      )}
      {actions.map((action, i) => (
        <div key={i} style={{
          border: "1px solid var(--border-soft)", borderRadius: "var(--radius-lg)",
          padding: 12, background: "var(--bg-surface)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
            <div style={{
              width: 26, height: 26, borderRadius: 7, display: "flex", alignItems: "center",
              justifyContent: "center", background: tint(SIG.blue, 16), color: SIG.blue, flexShrink: 0,
            }}>
              <Icon name={ACTION_ICON[action.action_type] || "settings"} size={14} />
            </div>
            <select className="input" style={{ flex: 1 }} value={action.action_type}
              onChange={e => setAction(i, { ...action, action_type: e.target.value, config: {} })}>
              {Object.entries(meta.action_types).map(([key, def]) => (
                <option key={key} value={key}>{tr(key === "send_email" ? "Send an email" : def.label)}</option>
              ))}
            </select>
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="btn btn-ghost btn-sm" aria-label={tr("Move up")}>
              <Icon name="chevron-down" size={13} style={{ transform: "rotate(180deg)" }} />
            </button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === actions.length - 1} className="btn btn-ghost btn-sm" aria-label={tr("Move down")}>
              <Icon name="chevron-down" size={13} />
            </button>
            <button type="button" onClick={() => removeAction(i)} className="btn btn-ghost btn-sm" aria-label={tr("Remove action")}>
              <Icon name="trash" size={13} />
            </button>
          </div>
          <ActionConfigFields action={action} meta={meta} onChange={next => setAction(i, next)} />
        </div>
      ))}

      <button type="button" onClick={addAction} className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
        <Icon name="plus" size={13} /> {tr("Add action")}
      </button>
    </div>
  );
}

// Small collapsible reference for every token render_template() understands
// (kept in sync server-side — see automations/engine.py's TEMPLATE_VARIABLES,
// which is exactly what meta.template_variables is). Drop this under any
// action's template-bearing field(s).
function VariableHints({ meta }) {
  const vars = meta.template_variables || [];
  if (!vars.length) return null;
  return (
    <details style={{ fontSize: 11, color: "var(--text-muted)" }}>
      <summary style={{ cursor: "pointer" }}>{tr("Available variables")}</summary>
      <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 2 }}>
        {vars.map(v => (
          <div key={v.token}>
            <code>{v.token}</code> — {tr(v.description)}
          </div>
        ))}
      </div>
    </details>
  );
}

// Who gets the email: the task's assignee, chosen people, or both. Without
// chosen people the assignee is the only recipient, so that box stays ticked.
function EmailRecipients({ cfg, users, onChange }) {
  const [query, setQuery] = useState("");
  const ids = cfg.recipient_ids || [];
  const chosen = new Set(ids);
  const toAssignee = cfg.to_assignee !== false || !ids.length;
  const toggle = id => {
    const next = chosen.has(id) ? ids.filter(x => x !== id) : [...ids, id];
    onChange({ recipient_ids: next, to_assignee: next.length ? toAssignee : true });
  };
  const name = id => users.find(u => u.id === id)?.display_name || tr("Someone who is no longer active");
  const q = query.trim().toLowerCase();
  const shown = q ? users.filter(u => (u.display_name || "").toLowerCase().includes(q)) : users;
  return (
    <fieldset className="mail-to">
      <legend className="form-label">{tr("Send to")}</legend>
      <label className="check">
        <input type="checkbox" checked={toAssignee} disabled={!ids.length} onChange={e => onChange({ to_assignee: e.target.checked })} />
        {tr("The task's assignee")}
      </label>
      {ids.length > 0 && (
        <ul className="mail-to-chosen" aria-label={tr("Chosen people")}>
          {ids.map(id => (
            <li key={id}>{name(id)}
              <button type="button" onClick={() => toggle(id)} aria-label={tr("Remove {name}", { name: name(id) })}><Icon name="x" size={11} /></button>
            </li>
          ))}
        </ul>
      )}
      <input className="input" type="search" placeholder={tr("Search people to add")} aria-label={tr("Search people to add")}
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
      <div className="mail-to-list">
        {shown.map(u => (
          <label key={u.id} className="check">
            <input type="checkbox" checked={chosen.has(u.id)} onChange={() => toggle(u.id)} /> {u.display_name}
          </label>
        ))}
        {!shown.length && <p className="field-note">{tr("No one matches")}</p>}
      </div>
      {ids.length > 0 && <p className="field-note">{tr("Chosen people get this email even if they aren't in the project.")}</p>}
    </fieldset>
  );
}

function ActionConfigFields({ action, meta, onChange }) {
  const cfg = action.config || {};
  const set = (patch) => onChange({ ...action, config: { ...cfg, ...patch } });

  switch (action.action_type) {
    case "create_task": {
      // Categories are project-scoped (project_categories.project_id), so
      // the category dropdown only ever shows categories belonging to
      // whichever project this action targets — "Same project" (no
      // target_project_id set) falls back filtering by nothing, since we
      // don't know the triggering task's project_id here at config-build
      // time; in that case we show every category, grouped would be nicer
      // but this keeps it simple.
      const targetProjectId = cfg.target_project_id || null;
      const categoryOptions = (meta.categories || []).filter(
        c => !targetProjectId || c.project_id === targetProjectId
      );
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <input className="input" placeholder={tr("New task title — you can use {{task.title}}, etc.")}
            value={cfg.title_template || ""} onChange={e => set({ title_template: e.target.value })} />
          <VariableHints meta={meta} />
          <div style={{ display: "flex", gap: 8 }}>
            <select className="input" style={{ flex: 1 }} value={cfg.target_project_id || ""}
              onChange={e => set({ target_project_id: e.target.value ? Number(e.target.value) : null, category_id: null })}>
              <option value="">{tr("Same project")}</option>
              {(meta.projects || []).map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            <select className="input" style={{ flex: 1 }} value={cfg.assignee_id || ""}
              onChange={e => set({ assignee_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">{tr("Unassigned")}</option>
              {(meta.users || []).map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
            </select>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <select className="input" style={{ flex: 1 }} value={cfg.priority || ""}
              onChange={e => set({ priority: e.target.value || null })}>
              <option value="">{tr("Default priority")}</option>
              {(meta.priorities || []).map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
            <select className="input" style={{ flex: 1 }} value={cfg.category_id || ""}
              onChange={e => set({ category_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">{tr("No category")}</option>
              {categoryOptions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        </div>
      );
    }

    case "send_email":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <EmailRecipients cfg={cfg} users={meta.users || []} onChange={set} />
          <input className="input" placeholder={tr("Subject — you can use {{task.title}}, etc.")}
            value={cfg.subject_template || ""} onChange={e => set({ subject_template: e.target.value })} />
          <textarea className="input" rows={2} placeholder={tr("Message")}
            value={cfg.body_template || ""} onChange={e => set({ body_template: e.target.value })} />
          <VariableHints meta={meta} />
        </div>
      );

    case "set_status":
      return (
        <select className="input" value={cfg.status || ""} onChange={e => set({ status: e.target.value })}>
          <option value="">{tr("Select status…")}</option>
          {(meta.statuses || []).map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      );

    case "set_priority":
      return (
        <select className="input" value={cfg.priority || ""} onChange={e => set({ priority: e.target.value })}>
          <option value="">{tr("Select priority…")}</option>
          {["low", "medium", "high", "critical"].map(p => <option key={p} value={p}>{tr(p)}</option>)}
        </select>
      );

    case "assign_to":
      return (
        <select className="input" value={cfg.assignee_id || ""} onChange={e => set({ assignee_id: e.target.value })}>
          <option value="">{tr("Select user…")}</option>
          {(meta.users || []).map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
        </select>
      );

    case "post_logbook_event":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <select className="input" value={cfg.integration_id || ""}
            onChange={e => set({ integration_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{tr("Select logbook integration…")}</option>
            {(meta.logbook_integrations || []).map(i => (
              <option key={i.id} value={i.id} disabled={!i.enabled}>
                {i.display_name}{!i.enabled ? ` (${tr("disabled")})` : ""}
              </option>
            ))}
          </select>
          <textarea className="input" rows={2} placeholder={tr("Record text — you can use {{task.title}}, etc.")}
            value={cfg.description_template || ""} onChange={e => set({ description_template: e.target.value })} />
          <VariableHints meta={meta} />
          <div style={{ display: "flex", gap: 8 }}>
            <input className="input" style={{ flex: 1 }} placeholder={tr("Event type (optional — uses the logbook's default if blank)")}
              value={cfg.event_type || ""} onChange={e => set({ event_type: e.target.value })} />
            <select className="input" style={{ flex: 1 }} value={cfg.severity || ""}
              onChange={e => set({ severity: e.target.value || null })}>
              <option value="">{tr("Use the integration's own mapping/default")}</option>
              {(meta.logbook_severities || []).map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            {tr("Severity priority: this field, if set, wins over the integration's own priority mapping and default severity.")}
          </div>
          {!(meta.logbook_integrations || []).length && (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {tr("No logbook integrations configured yet — add one under Administration → Integrations.")}
            </div>
          )}
        </div>
      );

    case "move_to_project":
      return (
        <select className="input" value={cfg.target_project_id || ""} onChange={e => set({ target_project_id: e.target.value })}>
          <option value="">{tr("Select project…")}</option>
          {(meta.projects || []).map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      );

    case "add_comment":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea className="input" rows={2} placeholder={tr("Comment text — you can use {{task.title}}, {{task.status}}, etc.")}
            value={cfg.body_template || ""} onChange={e => set({ body_template: e.target.value })} />
          <VariableHints meta={meta} />
        </div>
      );

    case "create_subtask":
      return (
        <input className="input" placeholder={tr("Subtask title — you can use {{task.title}}, etc.")}
          value={cfg.title_template || ""} onChange={e => set({ title_template: e.target.value })} />
      );

    case "send_notification":
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <select className="input" multiple style={{ minHeight: 64 }}
            value={cfg.recipients || []}
            onChange={e => set({ recipients: Array.from(e.target.selectedOptions, o => o.value) })}>
            {(meta.users || []).map(u => <option key={u.id} value={u.id}>{u.display_name}</option>)}
          </select>
          <textarea className="input" rows={2} placeholder={tr("Notification message")}
            value={cfg.message_template || ""} onChange={e => set({ message_template: e.target.value })} />
        </div>
      );

    case "call_webhook":
      // The webhook's url/method/headers and the JSON body's shape all live
      // on the integration itself (Administration → Integrations →
      // Webhooks) — this action just picks which one to fire. That's where
      // headers and body fields are built from rows, never typed as JSON.
      return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <select className="input" value={cfg.integration_id || ""}
            onChange={e => set({ integration_id: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{tr("Select webhook…")}</option>
            {(meta.webhook_integrations || []).map(i => (
              <option key={i.id} value={i.id} disabled={!i.enabled}>
                {i.display_name}{!i.enabled ? ` (${tr("disabled")})` : ""}
              </option>
            ))}
          </select>
          {!(meta.webhook_integrations || []).length && (
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {tr("No webhooks configured yet — add one under Administration → Integrations → Webhooks.")}
            </div>
          )}
        </div>
      );

    default:
      return null;
  }
}
