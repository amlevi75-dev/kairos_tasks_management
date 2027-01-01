import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../App";
import { getLang, tr, trVal } from "../i18n";
import DateInput from "./DateInput";
import Icon from "./Icon";

// AI help through the organisation's Ollama server. What the model writes is
// always shown as plain text, and nothing is saved until the user says so.

// Asked once and shared, then again after a minute, so a list with many rows
// costs one request.
let asked = null;
let askedAt = 0;
export function useAI() {
  const [ai, setAi] = useState(null);
  useEffect(() => {
    let gone = false;
    if (!asked || Date.now() - askedAt > 60000) {
      askedAt = Date.now();
      asked = apiFetch("/ai/status").catch(() => null);
    }
    asked.then(s => { if (!gone) setAi(s?.available ? s : null); });
    return () => { gone = true; };
  }, []);
  return ai;
}

/** "Catch me up": where a task stands, from its comments. */
export function CatchUp({ taskId, comments }) {
  const ai = useAI();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState(null);
  const [forCount, setForCount] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!ai || comments < 3) return null;
  const run = async () => {
    setBusy(true);
    setError("");
    try {
      const a = await apiFetch(`/ai/tasks/${taskId}/catch-up`, { method: "POST", body: JSON.stringify({ language: getLang() }) });
      if (mounted.current) { setAnswer(a); setForCount(comments); }
    } catch (e) { if (mounted.current) setError(e.message); }
    if (mounted.current) setBusy(false);
  };
  const fresh = answer && forCount === comments;
  const part = (title, points) => points.length > 0 && <div><h4>{tr(title)}</h4><ul>{points.map((p, i) => <li key={i} dir="auto">{p}</li>)}</ul></div>;
  return <section className="ai-sum" aria-label={tr("Catch me up")} aria-busy={busy}>
    {answer && <>
      {answer.summary && <p dir="auto">{answer.summary}</p>}
      {part("Decided", answer.decided)}
      {part("Still open", answer.open)}
      {part("Waiting for", answer.waiting_for)}
      <p className="field-note">{answer.used < answer.comments ? tr("Written by AI from the latest {n} of {total} comments. Check the comments before you rely on it.", { n: answer.used, total: answer.comments })
        : tr("Written by AI. Check the comments before you rely on it.")}</p>
    </>}
    {error && <p className="xd-error" role="alert">{error}</p>}
    {!fresh && <button type="button" className="btn btn-ghost btn-sm" onClick={run} disabled={busy}>
      <Icon name="list-check" size={14} /> {busy ? tr("Reading the comments…") : answer ? tr("Update the summary") : tr("Catch me up")}</button>}
  </section>;
}

const PRIORITIES = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["critical", "Critical"]];
const asHtml = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`).replace(/\n/g, "<br>");
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Paste a text, check the tasks found in it, create the ones you want. */
export function TasksFromText({ projectId, members, isLight, maxChars, onCreate, onClose }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState(null);
  const [use, setUse] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(0);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  const find = async () => {
    setBusy("find");
    setError("");
    request.current = new AbortController();
    try {
      const r = await apiFetch(`/ai/projects/${projectId}/tasks-from-text`, { method: "POST", signal: request.current.signal, body: JSON.stringify({ text, today: localToday() }) });
      setUse(r.use);
      setDone(0);
      setFound(r.tasks.map((t, i) => ({ ...t, key: i, keep: true, error: "" })));
    } catch (e) {
      if (e.name === "AbortError") return;
      setError(e.message);
    }
    setBusy("");
  };
  const change = (key, patch) => setFound(list => list.map(t => t.key === key ? { ...t, ...patch } : t));
  const chosen = (found || []).filter(t => t.keep);
  const create = async () => {
    setBusy("create");
    setError("");
    let made = 0;
    const left = [];
    for (const t of found) {
      if (!t.keep) { left.push(t); continue; }
      try {
        await onCreate({ title: t.title.trim(), description: t.description.trim() ? asHtml(t.description.trim()) : null, assignee_id: t.assignee_id, due_date: t.due_date, priority: t.priority, status: "new" });
        made += 1;
      } catch (e) { left.push({ ...t, error: e.message }); }
    }
    const total = done + made;
    setDone(total);
    apiFetch(`/ai/uses/${use}`, { method: "PUT", body: JSON.stringify({ created: total }) }).catch(() => {});
    if (!left.some(t => t.error)) return onClose();
    setFound(left);
    setError(tr("Some tasks could not be created. The others are in the project."));
    setBusy("");
  };
  const tooLong = text.trim().length > maxChars;

  return <div className="modal-overlay">
    <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="ai-tasks-title">
      <div className="modal-header"><h2 id="ai-tasks-title">{tr("Tasks from text")}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("Close")} disabled={busy === "create"}><Icon name="x" size={16} /></button></div>
      <div className="modal-body">
        {!found && <div className="form-group"><label className="form-label" htmlFor="ai-text">{tr("Paste an email or meeting notes")}</label>
          <textarea id="ai-text" className="input" rows={12} dir="auto" autoFocus value={text} disabled={!!busy} onChange={e => setText(e.target.value)} />
          <p className={tooLong ? "xd-error" : "field-note"}>{tooLong ? tr("This is {n} characters too long. Paste a shorter part.", { n: (text.trim().length - maxChars).toLocaleString("en-US") })
            : tr("You check every task before it is created. The text itself isn't saved.")}</p></div>}
        {found && !found.length && <p>{tr("No tasks were found in this text.")}</p>}
        {found?.length > 0 && <>
          <p className="field-note">{tr("Written by AI. Check the names and dates before you create the tasks.")}</p>
          <ol className="ai-tasks">{found.map(t => <li key={t.key} className={t.keep ? undefined : "is-off"}>
            <div className="ai-task-title"><input type="checkbox" checked={t.keep} disabled={!!busy} aria-label={tr("Create this task")} onChange={e => change(t.key, { keep: e.target.checked })} />
              <input className="input" dir="auto" value={t.title} disabled={!!busy || !t.keep} aria-label={tr("Title")} onChange={e => change(t.key, { title: e.target.value })} /></div>
            {t.keep && <>
              <div className="ai-task-facts">
                {!isLight && <label><span className="form-label">{tr("Assignee")}</span><select className="select" value={t.assignee_id ?? ""} disabled={!!busy} onChange={e => change(t.key, { assignee_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">{tr("Unassigned")}</option>{members.map(m => <option key={m.id} value={m.id}>{m.display_name}</option>)}</select></label>}
                <label><span className="form-label">{tr("Due Date")}</span><DateInput value={t.due_date || ""} disabled={!!busy} aria-label={tr("Due Date")} onChange={e => change(t.key, { due_date: e.target.value || null })} /></label>
                <label><span className="form-label">{tr("Priority")}</span><select className="select" value={t.priority} disabled={!!busy} onChange={e => change(t.key, { priority: e.target.value })}>
                  {PRIORITIES.map(([v, l]) => <option key={v} value={v}>{trVal("prio", v, l)}</option>)}</select></label>
              </div>
              {t.person && !t.assignee_id && !isLight && <p className="field-note">{tr("The text says {name}. Choose the person if they are in this project.", { name: t.person })}</p>}
              {t.description && <textarea className="input" rows={2} dir="auto" value={t.description} disabled={!!busy} aria-label={tr("Description")} onChange={e => change(t.key, { description: e.target.value })} />}
              {t.quote && <blockquote dir="auto">{t.quote}</blockquote>}
            </>}
            {t.error && <p className="xd-error" role="alert">{t.error}</p>}
          </li>)}</ol></>}
        {error && <p className="xd-error" role="alert">{error}</p>}
      </div>
      <div className="modal-footer">
        {found && <button type="button" className="btn btn-ghost" disabled={!!busy || done > 0} onClick={() => { setFound(null); setError(""); }}>{tr("Back to the text")}</button>}
        <button type="button" className="btn btn-ghost" disabled={busy === "create"} onClick={onClose}>{tr("Cancel")}</button>
        {!found && <button type="button" className="btn btn-primary" disabled={!!busy || text.trim().length < 10 || tooLong} onClick={find}>{busy ? tr("Reading the text…") : tr("Find tasks")}</button>}
        {found?.length > 0 && <button type="button" className="btn btn-primary" disabled={!!busy || !chosen.length || chosen.some(t => !t.title.trim())} onClick={create}>
          {busy ? tr("Creating…") : tr(chosen.length === 1 ? "Create 1 task" : "Create {n} tasks", { n: chosen.length })}</button>}
      </div>
    </div>
  </div>;
}
