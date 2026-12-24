import { tr, trVal, getLang } from "../i18n";
import { useState, useEffect } from "react";
import { apiFetch, fmtDate } from "../App";
import { SIG } from "../signals";
import DateInput from "./DateInput";
import Icon from "./Icon";

// Pieces shared by the campaign screens, the portfolio and the new-project form.

export const STAGE_STATUS = { not_started: "Not started", active: "Active", on_hold: "On hold", done: "Done" };
export const stageStatus = s => trVal("stage_status", s, STAGE_STATUS[s]);
export const STAGE_COLOR = { not_started: SIG.slate, active: SIG.amber, on_hold: SIG.violet, done: SIG.green };
const HEALTH = {
  late: ["Late", SIG.red], at_risk: ["At risk", SIG.amber], on_track: ["On track", SIG.green], done: ["Completed", SIG.green],
};

export const fileBase = () => window.location.port === "5173" ? "http://localhost:8000" : "";
export const dateRange = (a, b) => a || b ? tr("{from} to {to}", { from: fmtDate(a) || "…", to: fmtDate(b) || "…" }) : "";

export function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function reasonText(r) {
  if (r.code === "project_end") return tr("The project end date has passed");
  if (r.code === "stage_end") return tr("{stage} has passed its end date", { stage: r.stage });
  if (r.code === "overdue") return tr(r.n === 1 ? "1 overdue task" : "{n} overdue tasks", { n: r.n });
  if (r.code === "no_note") return tr("No status update for {n} days", { n: r.n });
  return "";
}
export function healthReasons(h) {
  const out = (h?.reasons || []).map(reasonText);
  if (h?.marked_by_owner) out.unshift(tr("Marked by the project owner"));
  return out;
}
export function HealthChip({ health }) {
  if (!health) return null;
  const [label, color] = HEALTH[health.status];
  return <span className="chip" style={{ "--c": color }} title={healthReasons(health).join("\n") || undefined}>{tr(label)}</span>;
}

// ── Stage timeline ───────────────────────────────────────────────────────────
// One line per stage, placed by its dates, so stages that run at the same time
// sit above each other instead of looking like steps in a row. A missing start
// or end uses the project's own date; a stage without dates gets a dashed,
// full-width track. A late stage grows a red tail up to today.
const DAY = 86400000;
const dayOf = s => Date.parse(String(s).slice(0, 10)) / DAY; // a bare date is read as UTC
const todayDay = () => { const d = new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };

function timelineScale(stages, start, end) {
  const dated = stages.filter(s => s.start_date || s.due_date);
  if (!dated.length) return null;
  const today = todayDay();
  const days = [start, end, ...dated.flatMap(s => [s.start_date, s.due_date])].filter(Boolean).map(dayOf);
  if (dated.some(s => s.status !== "done" && s.due_date && dayOf(s.due_date) < today)) days.push(today);
  const from = Math.min(...days), to = Math.max(Math.max(...days) + 1, from + 7);
  return { from, to, today, pct: d => (d - from) / (to - from) * 100 };
}

function monthTicks({ from, to, pct }) {
  const first = new Date(from * DAY), ticks = [];
  const months = Math.ceil((to - from) / 30), step = Math.max(1, Math.ceil(months / 8));
  for (let i = 1; ; i += step) {
    const t = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1);
    if (t / DAY >= to) return ticks;
    const long = months > 11;
    ticks.push({ at: pct(t / DAY), label: new Date(t).toLocaleDateString(getLang() === "he" ? "he-IL" : "en-GB", { month: "short", ...(long && { year: "2-digit" }), timeZone: "UTC" }) });
  }
}

const span = (from, to) => ({ insetInlineStart: `${from}%`, width: `${to - from}%` });

export function StageTimeline({ stages, start, end, compact = false, onOpen }) {
  const scale = timelineScale(stages, start, end);
  const showToday = scale && scale.today >= scale.from && scale.today <= scale.to;
  const track = s => {
    const label = [s.name, stageStatus(s.status), dateRange(s.start_date, s.due_date) || tr("No dates"), tr("{done} of {total} tasks done", { done: s.done, total: s.total })].join(", ");
    const done = s.status === "done" ? 100 : s.total ? s.done / s.total * 100 : 0;
    let place = null, tail = null;
    if (scale && (s.start_date || s.due_date)) {
      const b = s.due_date ? dayOf(s.due_date) + 1 : scale.to;
      const a = Math.min(s.start_date ? dayOf(s.start_date) : start ? dayOf(start) : scale.from, b - 1);
      place = span(scale.pct(a), scale.pct(b));
      if (s.status !== "done" && s.due_date && b <= scale.today) tail = span(scale.pct(b), scale.pct(Math.min(scale.today + 1, scale.to)));
    }
    return <span className="tl-track" role="img" aria-label={label} title={label} style={{ "--c": STAGE_COLOR[s.status] }}>
      <span className={`tl-bar${place ? "" : " is-undated"}`} style={place || span(0, 100)}><span style={{ width: `${done}%` }} /></span>
      {tail && <span className="tl-late" style={tail} />}
      {showToday && <span className="tl-today" style={{ insetInlineStart: `${scale.pct(scale.today + 0.5)}%` }} />}
    </span>;
  };
  if (compact) return <span className="tl is-compact">{stages.map(s => <span key={s.id}>{track(s)}</span>)}</span>;
  return <div className="tl">
    {scale && <div className="tl-row tl-axis" aria-hidden="true"><span /><span className="tl-track">
      {monthTicks(scale).map(t => <span key={t.at} className="tl-tick" style={{ insetInlineStart: `${t.at}%` }}>{t.label}</span>)}
    </span><span /></div>}
    {stages.map(s => <button key={s.id} type="button" className="tl-row" onClick={() => onOpen(s.id)}>
      <span className="tl-name"><strong><bdi>{s.name}</bdi></strong><span style={{ color: STAGE_COLOR[s.status] }}>{stageStatus(s.status)}</span></span>
      {track(s)}
      <span className="tl-count num">{s.done}/{s.total}{s.overdue > 0 && <span className="is-late">{tr("{n} overdue", { n: s.overdue })}</span>}</span>
    </button>)}
    {showToday && <p className="tl-key camp-quiet"><span className="tl-key-line" /> {tr("Today")}</p>}
  </div>;
}

// "Now in: X", or how many stages are running side by side.
export function runningText(stages) {
  const on = stages.filter(s => s.status === "active");
  const names = on.map(s => s.name).join(", ");
  return !on.length ? "" : on.length === 1 ? tr("Now in: {stages}", { stages: names }) : tr("{n} stages in parallel: {stages}", { n: on.length, stages: names });
}

// ── Network paths ────────────────────────────────────────────────────────────
// Browsers only follow file: links from an intranet HTTPS page with a policy
// set, and otherwise ignore the click without any message, so "Copy path" is
// always offered next to it.
const fileUrl = unc => "file://" + unc.replace(/^\\\\/, "").split("\\").map(encodeURIComponent).join("/");

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* http pages have no clipboard API */ }
  const el = document.createElement("textarea");
  el.value = text;
  el.style.cssText = "position:fixed;opacity:0";
  document.body.appendChild(el);
  el.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { el.remove(); }
}

export function PathActions({ path }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return <span className="path-actions">
    <a className="link-btn" href={fileUrl(path)} title={tr("If nothing opens, copy the path and paste it into File Explorer")}>{tr("Open folder")}</a>
    <button type="button" className="link-btn" onClick={async () => setCopied(await copyText(path))}>{copied ? tr("Copied") : tr("Copy path")}</button>
  </span>;
}

// ── Stage editor ─────────────────────────────────────────────────────────────
let nextKey = 1;
export const newStage = (name = "") => ({ key: `n${nextKey++}`, id: null, name, lead_id: null, start_date: null, due_date: null, status: "not_started" });
export const stagePayload = rows => rows.map(({ id, name, lead_id, start_date, due_date, status }) => ({
  id, name: name.trim(), lead_id: lead_id || null, start_date: start_date || null, due_date: due_date || null, status,
}));

export function StageEditor({ rows, onChange, members }) {
  const [templates, setTemplates] = useState([]);
  const [saveName, setSaveName] = useState(null);
  const [message, setMessage] = useState("");
  useEffect(() => { apiFetch("/campaigns/templates").then(setTemplates).catch(() => {}); }, []);

  const patch = (key, p) => onChange(rows.map(r => r.key === key ? { ...r, ...p } : r));
  const move = (i, d) => {
    const next = [...rows];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  const isNew = rows.every(r => !r.id);
  const saveTemplate = async () => {
    setMessage("");
    try {
      const t = await apiFetch("/campaigns/templates", { method: "POST", body: JSON.stringify({ name: saveName.trim(), stages: rows.map(r => r.name).filter(n => n.trim()) }) });
      setTemplates(ts => [...ts, t]);
      setSaveName(null);
      setMessage(tr("Template saved"));
    } catch (e) { setMessage(e.message); }
  };

  return <div className="stage-editor">
    <div className="stage-editor-head">
      <span className="form-label">{tr("Stages")}</span>
      {isNew && templates.length > 0 && <label className="xd-field"><span>{tr("Start from")}</span>
        <select className="select" value="" onChange={e => {
          const t = templates.find(x => String(x.id) === e.target.value);
          if (t) onChange(t.stages.map(n => newStage(n)));
        }}>
          <option value="">{tr("Choose a template…")}</option>
          {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>}
    </div>
    <ol className="stage-rows">
      <li className="stage-row stage-row-head" aria-hidden="true"><span className="stage-move" /><span className="stage-name">{tr("Stage")}</span>
        {members && <span className="stage-lead">{tr("Stage lead")}</span>}<span className="stage-date">{tr("Start Date")}</span><span className="stage-date">{tr("End date")}</span><span className="stage-bin" /></li>
      {rows.map((r, i) => <li key={r.key} className="stage-row">
        <span className="stage-move">
          <button type="button" className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={tr("Move {name} up", { name: r.name })}><Icon name="chevron-down" size={14} style={{ transform: "rotate(180deg)" }} /></button>
          <button type="button" className="icon-btn" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={tr("Move {name} down", { name: r.name })}><Icon name="chevron-down" size={14} /></button>
        </span>
        <input className="input stage-name" maxLength={80} value={r.name} placeholder={tr("Stage name")} aria-label={tr("Stage name")} onChange={e => patch(r.key, { name: e.target.value })} />
        {members && <select className="select" aria-label={tr("Stage lead")} value={r.lead_id || ""} onChange={e => patch(r.key, { lead_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">{tr("No lead")}</option>
          {members.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>}
        <span className="stage-date"><DateInput value={r.start_date || ""} max={r.due_date || undefined} aria-label={tr("Start Date")} onChange={e => patch(r.key, { start_date: e.target.value || null })} /></span>
        <span className="stage-date"><DateInput value={r.due_date || ""} min={r.start_date || undefined} aria-label={tr("End date")} onChange={e => patch(r.key, { due_date: e.target.value || null })} /></span>
        <button type="button" className="icon-btn" disabled={rows.length === 1} onClick={() => onChange(rows.filter(x => x.key !== r.key))} aria-label={tr("Remove {name}", { name: r.name })} title={tr("Remove {name}", { name: r.name })}><Icon name="trash" size={14} /></button>
      </li>)}
    </ol>
    <p className="field-note">{tr("Stages can run in parallel: give them overlapping dates.")}</p>
    <div className="stage-editor-foot">
      <button type="button" className="link-btn" onClick={() => onChange([...rows, newStage()])}><Icon name="plus" size={12} /> {tr("Add stage")}</button>
      {saveName === null
        ? <button type="button" className="link-btn" onClick={() => { setMessage(""); setSaveName(""); }}>{tr("Save as a template")}</button>
        : <span className="stage-template-save">
            <input className="input input-filter" autoFocus maxLength={120} placeholder={tr("Template name")} aria-label={tr("Template name")} value={saveName} onChange={e => setSaveName(e.target.value)} />
            <button type="button" className="btn btn-ghost btn-sm" disabled={!saveName.trim()} onClick={saveTemplate}>{tr("Save")}</button>
            <button type="button" className="link-btn" onClick={() => setSaveName(null)}>{tr("Cancel")}</button>
          </span>}
      {message && <span className="stage-message" role="status">{message}</span>}
    </div>
  </div>;
}

export function Modal({ title, onClose, children, footer, wide }) {
  return <div className="modal-overlay">
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: wide ? 900 : 560 }}>
      <div className="modal-header"><h2 className="modal-title">{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label={tr("Close")}><Icon name="x" size={16} /></button></div>
      <div className="modal-body">{children}</div>
      <div className="modal-footer">{footer}</div>
    </div>
  </div>;
}

// ── Status note, dates and visibility (any project type) ─────────────────────
export function StatusModal({ projectId, projectName, onClose, onSaved }) {
  const [form, setForm] = useState(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { apiFetch(`/campaigns/${projectId}/details`).then(setForm).catch(e => setError(e.message)); }, [projectId]);
  const set = p => setForm(f => ({ ...f, ...p }));
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/campaigns/${projectId}/details`, { method: "PUT", body: JSON.stringify(form) });
      if (note.trim()) await apiFetch(`/campaigns/${projectId}/updates`, { method: "POST", body: JSON.stringify({ body: note }) });
      onSaved();
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return <Modal title={tr("Project status: {name}", { name: projectName })} onClose={onClose} footer={<>
      <button className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
      <button className="btn btn-primary" onClick={save} disabled={busy || !form}>{busy ? tr("Saving…") : tr("Save")}</button>
    </>}>
    {form && <>
      <div className="form-group"><label className="form-label" htmlFor="st-note">{tr("What is going on?")}</label>
        <textarea id="st-note" className="input" dir="auto" rows={4} maxLength={2000} autoFocus value={note} onChange={e => setNote(e.target.value)} placeholder={tr("Two or three sentences for management. Leave empty to keep the last update.")} /></div>
      <div className="form-group"><label className="form-label" htmlFor="st-health">{tr("Status")}</label>
        <select id="st-health" className="select" value={form.health_override || ""} onChange={e => set({ health_override: e.target.value || null })}>
          <option value="">{tr("Work it out from the dates")}</option>
          <option value="at_risk">{tr("Mark as at risk")}</option>
          <option value="late">{tr("Mark as late")}</option>
        </select>
        <p className="field-note">{tr("You can make the status worse, but not hide a late project.")}</p></div>
      <div className="form-pair">
        <div className="form-group"><label className="form-label">{tr("Start Date")}</label><DateInput value={form.start_date || ""} onChange={e => set({ start_date: e.target.value || null })} /></div>
        <div className="form-group"><label className="form-label">{tr("End date")}</label><DateInput value={form.end_date || ""} onChange={e => set({ end_date: e.target.value || null })} /></div>
      </div>
      <label className="check"><input type="checkbox" checked={form.restricted} onChange={e => set({ restricted: e.target.checked })} /> {tr("Restricted: hide this project from the management portfolio")}</label>
    </>}
    {error && <div className="xd-error" role="alert">{error}</div>}
  </Modal>;
}

// ── Edit the stages of an existing campaign ──────────────────────────────────
export function StagesModal({ projectId, stages, members, onClose, onSaved }) {
  const [rows, setRows] = useState(() => stages.map(s => ({ ...s, key: `s${s.id}` })));
  const [moveTo, setMoveTo] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const removed = stages.filter(s => s.total > 0 && !rows.some(r => r.id === s.id));
  const kept = rows.filter(r => r.id);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const move_to = Object.fromEntries(removed.map(s => [s.id, Number(moveTo[s.id])]));
      await apiFetch(`/campaigns/${projectId}/stages`, { method: "PUT", body: JSON.stringify({ stages: stagePayload(rows), move_to }) });
      onSaved();
    } catch (e) { setError(e.message); setBusy(false); }
  };
  const ready = rows.every(r => r.name.trim()) && removed.every(s => kept.some(k => String(k.id) === moveTo[s.id]));
  return <Modal wide title={tr("Edit stages")} onClose={onClose} footer={<>
      <button className="btn btn-ghost" onClick={onClose}>{tr("Cancel")}</button>
      <button className="btn btn-primary" onClick={save} disabled={busy || !ready}>{busy ? tr("Saving…") : tr("Save")}</button>
    </>}>
    <StageEditor rows={rows} onChange={setRows} members={members} />
    {removed.map(s => <label key={s.id} className="stage-moveto">
      <span>{tr(s.total === 1 ? "Move the task in {name} to" : "Move the {n} tasks in {name} to", { n: s.total, name: s.name })}</span>
      <select className="select" value={moveTo[s.id] || ""} onChange={e => setMoveTo(m => ({ ...m, [s.id]: e.target.value }))}>
        <option value="">{tr("Choose a stage…")}</option>
        {kept.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
      </select>
    </label>)}
    <p className="field-note">{tr("Renaming or reordering a stage does not rename its folder on the file server.")}</p>
    {error && <div className="xd-error" role="alert">{error}</div>}
  </Modal>;
}
