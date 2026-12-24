import { tr, trVal } from "../i18n";
import { useState, useEffect, useMemo, useRef } from "react";
import { apiFetch, fmtDate } from "../App";
import { SIG, STATUS_COLORS, PRIO_COLORS } from "../signals";
import DateInput from "../components/DateInput";
import Icon from "../components/Icon";
import TaskModal from "../components/TaskModal";

// Cross-project dashboard for project owners. The server limits every answer
// to projects the user owns; this screen only chooses what to ask for.

const STATUSES = ["new", "open", "in_progress", "done"];
const STATUS_LABEL = { new: "New", open: "Open", in_progress: "In Progress", done: "Done" };
const PRIO_LABEL = { low: "Low", medium: "Medium", high: "High", critical: "Critical" };
const DIMENSIONS = [["project", "Project"], ["stage", "Stage"], ["category", "Category"], ["status", "Status"], ["assignee", "Assignee"]];
const DONE_PRESETS = [["", "Any time"], ["7d", "Last 7 days"], ["30d", "Last 30 days"], ["month", "This month"], ["last_month", "Last month"], ["custom", "Custom dates"]];

const DEFAULTS = {
  project_ids: [], statuses: [], categories: [], stages: [], assignee_ids: [],
  done_preset: "", done_from: null, done_to: null,
  include_subtasks: true, group_by: "project", charts: ["project", "category", "assignee"],
};

const statusLabel = s => trVal("status", s, STATUS_LABEL[s] || s);
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Turns a preset into dates at the moment of viewing, so a saved "last 30
// days" keeps moving instead of freezing on the day it was saved.
function doneRange(cfg) {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  switch (cfg.done_preset) {
    case "7d":         return [iso(new Date(y, m, d - 6)), iso(now)];
    case "30d":        return [iso(new Date(y, m, d - 29)), iso(now)];
    case "month":      return [iso(new Date(y, m, 1)), iso(now)];
    case "last_month": return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    case "custom":     return [cfg.done_from || null, cfg.done_to || null];
    default:           return [null, null];
  }
}

export default function CrossDashboard() {
  const [options, setOptions]     = useState(null);
  const [saved, setSaved]         = useState([]);
  const [activeId, setActiveId]   = useState(null);
  const [cfg, setCfg]             = useState(DEFAULTS);
  const [data, setData]           = useState(null);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing]     = useState(null); // { task, categories, readOnly }

  const set = patch => setCfg(c => ({ ...c, ...patch }));

  useEffect(() => {
    apiFetch("/dashboards/options").then(setOptions).catch(e => { setError(e.message); setLoading(false); });
    apiFetch("/dashboards").then(setSaved).catch(() => {});
  }, []);

  const [from, to] = doneRange(cfg);
  const hasRange = !!(from || to);
  const query = JSON.stringify({ ...cfg, done_from: from, done_to: to });
  const ownsAny = !!options?.projects.length;

  useEffect(() => {
    if (!ownsAny) { if (options) setLoading(false); return; }
    // `stale` drops an answer that a newer filter has already replaced.
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      apiFetch("/dashboards/query", { method: "POST", body: query })
        .then(d => { if (!stale) { setData(d); setError(""); } })
        .catch(e => { if (!stale) setError(e.message); })
        .finally(() => { if (!stale) setLoading(false); });
    }, 200);
    return () => { stale = true; clearTimeout(timer); };
  }, [query, ownsAny, reloadKey]);

  const active = saved.find(s => s.id === activeId);
  const dirty = active && JSON.stringify({ ...DEFAULTS, ...active.config }) !== JSON.stringify(cfg);

  const pickSaved = id => {
    const d = saved.find(s => String(s.id) === id);
    setActiveId(d ? d.id : null);
    // Rebuilt in DEFAULTS' key order: jsonb does not keep key order, and the
    // "unsaved changes" check compares serialised configs.
    setCfg(d ? { ...DEFAULTS, ...d.config } : DEFAULTS);
  };
  const saveNew = async name => {
    const d = await apiFetch("/dashboards", { method: "POST", body: JSON.stringify({ name, config: cfg }) });
    setSaved(s => [...s, d]);
    setActiveId(d.id);
  };
  const saveActive = async () => {
    try {
      const d = await apiFetch(`/dashboards/${active.id}`, { method: "PUT", body: JSON.stringify({ name: active.name, config: cfg }) });
      setSaved(s => s.map(x => x.id === d.id ? d : x));
    } catch (e) { setError(e.message); }
  };
  const removeActive = async () => {
    if (!confirm(tr("Delete the dashboard \"{name}\"?", { name: active.name }))) return;
    try {
      await apiFetch(`/dashboards/${active.id}`, { method: "DELETE" });
      setSaved(s => s.filter(x => x.id !== active.id));
      pickSaved("");
    } catch (e) { setError(e.message); }
  };

  // The full task is loaded before the form opens: the rows here carry no
  // description, and a form opened without it could save it back empty.
  const openTask = async row => {
    try {
      const [task, categories] = await Promise.all([
        apiFetch(`/tasks/${row.id}`),
        apiFetch(`/projects/${row.project_id}/categories`).catch(() => []),
      ]);
      setEditing({ task, categories });
    } catch (e) { setError(e.message); }
  };

  if (options && !ownsAny) return <div className="dash">
    <header className="dash-head"><h1 className="dash-title">{tr("Cross-project dashboard")}</h1></header>
    <p className="xd-empty">{tr("This dashboard covers projects you own. You don't own any active projects yet.")}</p>
  </div>;

  const t = data?.totals;
  const isDefault = JSON.stringify(cfg) === JSON.stringify(DEFAULTS);
  const labelFor = (dim, g) => dim === "status" ? statusLabel(g.key)
    : g.label || tr({ category: "Uncategorized", stage: "No stage" }[dim] || "Unassigned");

  return <div className="dash xd">
    <header className="xd-head">
      <div>
        <h1 className="dash-title">{tr("Cross-project dashboard")}</h1>
        <p className="dash-sub">{tr("Tasks across the projects you own")}</p>
      </div>
      <div className="xd-saved">
        {saved.length > 0 && <select className="select" aria-label={tr("Saved dashboards")} value={activeId || ""} onChange={e => pickSaved(e.target.value)}>
          <option value="">{tr("Saved dashboards…")}</option>
          {saved.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>}
        {dirty && <button type="button" className="btn btn-primary btn-sm" onClick={saveActive}>{tr("Save changes")}</button>}
        <SaveAs onSave={saveNew} />
        {active && <button type="button" className="icon-btn" onClick={removeActive} title={tr("Delete dashboard")} aria-label={tr("Delete dashboard")}><Icon name="trash" size={14} /></button>}
      </div>
    </header>

    <div className="xd-filters" role="group" aria-label={tr("Filters")}>
      <MultiSelect label={tr("Projects")} selected={cfg.project_ids} onChange={v => set({ project_ids: v })}
        options={(options?.projects || []).map(p => ({ value: p.id, label: p.name, color: p.color }))} />
      <MultiSelect label={tr("Status")} selected={hasRange ? ["done"] : cfg.statuses} onChange={v => set({ statuses: v })}
        disabled={hasRange} title={hasRange ? tr("A completion date range shows done tasks only") : undefined}
        options={STATUSES.map(s => ({ value: s, label: statusLabel(s), color: STATUS_COLORS[s] }))} />
      <MultiSelect label={tr("Category")} selected={cfg.categories} onChange={v => set({ categories: v })}
        options={[...(options?.categories || []).map(c => ({ value: c, label: c })), { value: "", label: tr("Uncategorized") }]} />
      {options?.stages?.length > 0 && <MultiSelect label={tr("Stage")} selected={cfg.stages} onChange={v => set({ stages: v })}
        options={[...options.stages.map(s => ({ value: s, label: s })), { value: "", label: tr("No stage") }]} />}
      <MultiSelect label={tr("Assignee")} selected={cfg.assignee_ids} onChange={v => set({ assignee_ids: v })}
        options={[...(options?.assignees || []).map(a => ({ value: a.id, label: a.display_name })), { value: 0, label: tr("Unassigned") }]} />
      <label className="xd-field">
        <span>{tr("Done")}</span>
        <select className="select" value={cfg.done_preset} onChange={e => set({ done_preset: e.target.value, done_from: null, done_to: null })}>
          {DONE_PRESETS.map(([v, l]) => <option key={v} value={v}>{tr(l)}</option>)}
        </select>
      </label>
      {cfg.done_preset === "custom" && <div className="xd-range">
        <span>{tr("From")}</span>
        <DateInput value={cfg.done_from || ""} onChange={e => set({ done_from: e.target.value || null })} />
        <span>{tr("To")}</span>
        <DateInput value={cfg.done_to || ""} onChange={e => set({ done_to: e.target.value || null })} />
      </div>}
      <label className="check"><input type="checkbox" checked={cfg.include_subtasks} onChange={e => set({ include_subtasks: e.target.checked })} /> {tr("Include subtasks")}</label>
      <MultiSelect label={tr("Charts")} plain selected={cfg.charts} onChange={v => set({ charts: v })}
        options={DIMENSIONS.map(([v, l]) => ({ value: v, label: tr(l) }))} />
      {!isDefault && !active && <button type="button" className="link-btn" onClick={() => setCfg(DEFAULTS)}>{tr("Clear all")}</button>}
    </div>

    {error && <div className="xd-error" role="alert">{error}</div>}
    {!data && loading && <div className="skeleton skeleton-card" />}

    {data && <div className={`xd-results${loading ? " is-loading" : ""}`} aria-busy={loading}>
      <dl className="ledger xd-ledger">
        <Figure label={tr("Tasks")} value={t.total} color={SIG.violet} sub={t.subtasks > 0 ? tr("incl. {n} subtasks", { n: t.subtasks }) : null} />
        {STATUSES.map(s => <Figure key={s} label={statusLabel(s)} value={t[s]} color={STATUS_COLORS[s]} />)}
        <Figure label={tr("Overdue")} value={t.overdue} color={SIG.red} />
      </dl>

      {t.total > 0 && cfg.charts.length > 0 && <>
        <div className="xd-charts">
          {DIMENSIONS.filter(([d]) => cfg.charts.includes(d)).map(([d, l]) =>
            <Breakdown key={d} title={tr("By {what}", { what: tr(l) })} rows={data.breakdown[d]} labelOf={g => labelFor(d, g)} />)}
        </div>
        <ul className="xd-legend" aria-label={tr("Status")}>
          {STATUSES.map(s => <li key={s} style={{ "--c": STATUS_COLORS[s] }}>{statusLabel(s)}</li>)}
        </ul>
      </>}

      <section aria-labelledby="xd-tasks">
        <div className="dash-panel-head">
          <h2 id="xd-tasks">{tr("Tasks")}</h2>
          <label className="xd-field"><span>{tr("Group by")}</span>
            <select className="select" value={cfg.group_by} onChange={e => set({ group_by: e.target.value })}>
              {DIMENSIONS.map(([v, l]) => <option key={v} value={v}>{tr(l)}</option>)}
            </select>
          </label>
        </div>
        {data.truncated && <p className="xd-note">{tr("Showing the first {n} tasks. The totals and charts cover all {total}.", { n: data.tasks.length, total: t.total })}</p>}
        {t.total === 0
          ? <p className="xd-empty">{tr("No tasks match these filters.")}</p>
          : <TaskTable tasks={data.tasks} groupBy={cfg.group_by} groups={data.breakdown[cfg.group_by]} labelOf={g => labelFor(cfg.group_by, g)} onOpen={openTask} />}
      </section>
    </div>}

    {editing && <TaskModal task={editing.task} projectId={editing.task.project_id} projectCategories={editing.categories}
      onSave={() => { setEditing(null); setReloadKey(k => k + 1); }}
      onClose={() => { setEditing(null); setReloadKey(k => k + 1); }} />}
  </div>;
}

function Figure({ label, value, color, sub }) {
  return <div className="ledger-cell" style={{ "--c": color }}>
    <dt>{label}{sub && <span className="xd-figure-sub">{sub}</span>}</dt>
    <dd className="num">{value}</dd>
  </div>;
}

// One bar per project/category/…, split by status. Bar length is relative to
// the longest one, so rows compare with each other.
function Breakdown({ title, rows, labelOf }) {
  const [all, setAll] = useState(false);
  const max = Math.max(...rows.map(r => r.total), 1);
  const shown = all ? rows : rows.slice(0, 8);
  return <section className="xd-chart">
    <h2>{title}</h2>
    <ul>
      {shown.map(r => <li key={r.key}>
        <span className="xd-bar-label" title={labelOf(r)}><bdi>{labelOf(r)}</bdi></span>
        <span className="xd-bar" role="img" aria-label={STATUSES.filter(s => r[s]).map(s => `${statusLabel(s)}: ${r[s]}`).join(", ")}>
          {STATUSES.filter(s => r[s]).map(s => <span key={s} title={`${statusLabel(s)}: ${r[s]}`}
            style={{ width: `${r[s] / max * 100}%`, background: STATUS_COLORS[s] }} />)}
        </span>
        <span className="xd-bar-total num">{r.total}</span>
      </li>)}
    </ul>
    {rows.length > 8 && <button type="button" className="link-btn" onClick={() => setAll(a => !a)}>{all ? tr("Show less") : tr("Show all {n}", { n: rows.length })}</button>}
  </section>;
}

const groupKey = {
  project: t => String(t.project_id),
  stage: t => (t.stage_name || "").toLowerCase(),
  category: t => (t.category_name || "").toLowerCase(),
  status: t => t.status,
  assignee: t => String(t.assignee_id || 0),
};

function TaskTable({ tasks, groupBy, groups, labelOf, onOpen }) {
  const [collapsed, setCollapsed] = useState({});
  const byGroup = useMemo(() => {
    const m = {};
    tasks.forEach(t => (m[groupKey[groupBy](t)] ||= []).push(t));
    return m;
  }, [tasks, groupBy]);
  const today = iso(new Date());
  const hasStages = tasks.some(t => t.stage_name);

  return <div className="xd-groups">
    {groups.filter(g => byGroup[g.key]).map(g => {
      const list = byGroup[g.key], ids = new Set(list.map(t => t.id));
      const id = `${groupBy}:${g.key}`, closed = collapsed[id];
      const color = groupBy === "status" ? STATUS_COLORS[g.key] : g.color || SIG.slate;
      return <section key={g.key} className="group" style={{ "--c": color }}>
        <button type="button" className="group-head" aria-expanded={!closed} onClick={() => setCollapsed(c => ({ ...c, [id]: !closed }))}>
          <Icon name={closed ? "chevron-right" : "chevron-down"} />
          <span className="xd-group-name" dir="auto">{labelOf(g)}</span>
          <span className="group-count num">{g.total}</span>
        </button>
        {!closed && <div className="group-scroll"><table className="xd-table">
          <thead><tr>
            <th scope="col">{tr("Task")}</th>
            {groupBy !== "project" && <th scope="col">{tr("Project")}</th>}
            {hasStages && groupBy !== "stage" && <th scope="col">{tr("Stage")}</th>}
            {groupBy !== "category" && <th scope="col">{tr("Category")}</th>}
            {groupBy !== "status" && <th scope="col">{tr("Status")}</th>}
            <th scope="col">{tr("Priority")}</th>
            {groupBy !== "assignee" && <th scope="col">{tr("Assignee")}</th>}
            <th scope="col">{tr("Due")}</th>
            <th scope="col">{tr("Completed")}</th>
          </tr></thead>
          <tbody>{list.map(t => {
            // A subtask sits right under its parent when both are in this
            // group; otherwise its parent is named beside it.
            const nested = t.parent_task_id && ids.has(t.parent_task_id);
            const late = t.status !== "done" && t.due_date && t.due_date.slice(0, 10) < today;
            return <tr key={t.id}>
              <td className={`xd-title${nested ? " is-sub" : ""}`}>
                {t.parent_task_id && <Icon name="corner-right" size={12} label={tr("Subtask")} />}
                <button type="button" dir="auto" onClick={() => onOpen(t)}>{t.title}</button>
                {t.parent_task_id && !nested && <span className="xd-parent" dir="auto">{tr("in {title}", { title: t.parent_title })}</span>}
              </td>
              {groupBy !== "project" && <td dir="auto">{t.project_name}</td>}
              {hasStages && groupBy !== "stage" && <td dir="auto">{t.stage_name || <span className="cell-quiet">–</span>}</td>}
              {groupBy !== "category" && <td>{t.category_name ? <span className="chip" style={{ "--c": t.category_color || SIG.slate }}>{t.category_name}</span> : <span className="cell-quiet">–</span>}</td>}
              {groupBy !== "status" && <td><span className="chip" style={{ "--c": STATUS_COLORS[t.status] }}>{statusLabel(t.status)}</span></td>}
              <td><span className="chip chip-line" style={{ "--c": PRIO_COLORS[t.priority] }}>{trVal("prio", t.priority, PRIO_LABEL[t.priority] || t.priority)}</span></td>
              {groupBy !== "assignee" && <td>{t.assignee_name || <span className="cell-quiet">{tr("Unassigned")}</span>}</td>}
              <td className={`num${late ? " is-late" : ""}`}>{fmtDate(t.due_date) || <span className="cell-quiet">–</span>}</td>
              <td className="num">{fmtDate(t.completed_at) || <span className="cell-quiet">–</span>}</td>
            </tr>;
          })}</tbody>
        </table></div>}
      </section>;
    })}
  </div>;
}

function useDismiss(open, close) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (!ref.current?.contains(e.target)) close(); };
    const onKey = e => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);
  return ref;
}

// Nothing ticked means "all". `plain` is for lists where nothing ticked
// really means none (the chart picker).
function MultiSelect({ label, options, selected, onChange, disabled, title, plain }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useDismiss(open, () => setOpen(false));
  const names = options.filter(o => selected.includes(o.value)).map(o => o.label);
  const summary = names.length === 0 ? (plain ? tr("None") : tr("All")) : names.length === 1 ? names[0] : String(names.length);
  const shown = q ? options.filter(o => o.label.toLowerCase().includes(q.toLowerCase())) : options;
  return <div className="xd-multi" ref={ref}>
    <button type="button" className={`btn btn-ghost btn-sm${selected.length && !plain ? " is-set" : ""}`} disabled={disabled} title={title}
      aria-expanded={open} aria-haspopup="true" onClick={() => { setQ(""); setOpen(o => !o); }}>
      {label}: <span className="xd-multi-value" dir="auto">{summary}</span> <Icon name="chevron-down" size={12} />
    </button>
    {open && !disabled && <div className="popover xd-multi-pop" role="group" aria-label={label}>
      {options.length > 8 && <input className="input input-filter" autoFocus placeholder={tr("Search…")} aria-label={tr("Search…")} value={q} onChange={e => setQ(e.target.value)} />}
      <div className="xd-multi-list">
        {shown.map(o => <label key={String(o.value)} className="check">
          <input type="checkbox" checked={selected.includes(o.value)}
            onChange={() => onChange(selected.includes(o.value) ? selected.filter(v => v !== o.value) : [...selected, o.value])} />
          {o.color && <span className="nav-dot" style={{ background: o.color }} aria-hidden="true" />}
          <span dir="auto">{o.label}</span>
        </label>)}
      </div>
      {selected.length > 0 && !plain && <button type="button" className="link-btn" onClick={() => onChange([])}>{tr("Show all")}</button>}
    </div>}
  </div>;
}

function SaveAs({ onSave }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ref = useDismiss(open, () => setOpen(false));
  const submit = async e => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try { await onSave(name.trim()); setName(""); setOpen(false); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <div className="xd-multi" ref={ref}>
    <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => { setError(""); setOpen(o => !o); }}><Icon name="star" size={14} /> {tr("Save as…")}</button>
    {open && <form className="popover views-popover xd-save-pop" onSubmit={submit}>
      <input className="input" autoFocus maxLength={120} placeholder={tr("Dashboard name")} aria-label={tr("Dashboard name")} value={name} onChange={e => setName(e.target.value)} />
      {error && <div className="xd-error" role="alert">{error}</div>}
      <button className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>{busy ? tr("Saving…") : tr("Save")}</button>
    </form>}
  </div>;
}
