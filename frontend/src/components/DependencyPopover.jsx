import { tr, trVal } from "../i18n";
import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../App";
import { statusColor } from "../signals";
import Icon from "./Icon";
import useCellPopover from "./useCellPopover";

/**
 * Dependencies of one task in its list-view row. The cell is drawn from the
 * project's dependency list that the page already holds; the full lists (with
 * the ids needed to remove a link) are loaded when the popover opens.
 */
const TYPES = [["finish_to_start", "lock", "Blocked by"], ["relates_to", "link", "Relates to"]];
const STATUS_LABEL = { new: "New", open: "Open", in_progress: "In Progress", done: "Done" };
const blocks = d => (d.dep_type || "finish_to_start") === "finish_to_start";

export default function DependencyPopover({ taskId, links, taskById, canEdit = true, onChanged }) {
  const { open, setOpen, btnRef, boxRef, style } = useCellPopover(340, 420);
  const [deps, setDeps]   = useState(null);
  const [type, setType]   = useState("finish_to_start");
  const [q, setQ]         = useState("");
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState("");

  const refresh = () => apiFetch(`/tasks/${taskId}/dependencies`).then(setDeps);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setError("");
    setDeps(null);
    refresh().catch(e => setError(e.message));
  }, [open, taskId]);

  const run = async (path, options) => {
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/tasks/${taskId}/dependencies${path}`, options);
      setQ("");
      await refresh();
      onChanged?.();
    } catch (e) {
      setError(e.message || tr("Request failed"));
    }
    setBusy(false);
  };
  const add = id => run("", { method: "POST", body: JSON.stringify({ depends_on_id: id, dep_type: type }) });
  const remove = depId => run(`/${depId}`, { method: "DELETE" });

  // Open blockers come first: they are what keeps the task from closing.
  const out = links?.out || [], into = links?.into || [];
  const isOpen = d => blocks(d) && taskById[d.depends_on_id]?.status !== "done";
  const sorted = [...out].sort((a, b) => isOpen(b) - isOpen(a));
  const nameOf = id => taskById[id]?.title || `#${id}`;
  const summary = [
    ...sorted.map(d => `${tr(blocks(d) ? "Blocked by" : "Relates to")}: ${nameOf(d.depends_on_id)}`),
    ...into.map(d => `${tr(blocks(d) ? "Blocks" : "Relates to")}: ${nameOf(d.task_id)}`)
  ].join("\n");
  const first = sorted[0];
  const text = first
    ? <><Icon name={!blocks(first) ? "link" : isOpen(first) ? "lock" : "check"} size={12} className={isOpen(first) ? "dep-open" : "dep-quiet"} />
        <bdi className="collab-first">{nameOf(first.depends_on_id)}</bdi>
        {out.length > 1 && <span className="chip chip-quiet num" dir="ltr">+{out.length - 1}</span>}</>
    : into.length
      ? <span className="cell-quiet">{tr(blocks(into[0]) ? "Blocks" : "Relates to")} <span className="num">{into.length}</span></span>
      : <span className="cell-quiet">–</span>;

  const linked = new Set([taskId, ...(deps?.blockers || []).map(d => d.id)]);
  const needle = q.trim().toLowerCase().replace(/^#/, "");
  const results = needle ? Object.values(taskById)
    .filter(t => !linked.has(t.id) && (t.title.toLowerCase().includes(needle) || String(t.id).includes(needle))).slice(0, 8) : [];

  const status = s => <span className="chip" style={{ "--c": statusColor(s) }}>{trVal("status", s, STATUS_LABEL[s] || s)}</span>;
  const list = (title, rows, removable) => rows.length > 0 && <section>
    <h3>{title}</h3>
    <ul>{rows.map(d => <li key={d.dep_id}>
      <span className="dep-name" dir="auto" title={d.title}>{d.title}</span>{status(d.status)}
      {removable && canEdit && <button type="button" className="icon-btn" disabled={busy} onClick={() => remove(d.dep_id)}
        aria-label={tr("Remove {name}", { name: d.title })}><Icon name="x" size={14} /></button>}
    </li>)}</ul>
  </section>;
  const blockers = deps?.blockers || [], blocking = deps?.blocking || [];

  return <>
    <button ref={btnRef} type="button" className="collab-cell" aria-haspopup="dialog" aria-expanded={open}
      title={summary || tr("Dependencies")} aria-label={summary ? `${tr("Dependencies")}: ${summary}` : tr("Dependencies")}
      onClick={() => setOpen(v => !v)}>{text}</button>
    {open && createPortal(<div ref={boxRef} className="files-pop dep-pop" role="dialog" aria-label={tr("Dependencies")} style={style}>
      <div className="files-pop-head">{tr("Dependencies")}</div>
      {!deps && !error && <p className="files-pop-empty">{tr("Loading…")}</p>}
      {deps && <div className="dep-lists">
        {blockers.length + blocking.length === 0 && <p className="files-pop-empty">{tr("No dependencies set")}</p>}
        {list(tr("This task is blocked by"), blockers.filter(blocks), true)}
        {list(tr("This task is blocking"), blocking.filter(blocks), false)}
        {list(tr("Relates to"), blockers.filter(d => !blocks(d)), true)}
        {list(tr("Linked from"), blocking.filter(d => !blocks(d)), false)}
      </div>}
      {deps && canEdit && <div className="dep-add">
        <div className="seg" role="group" aria-label={tr("Add Dependency")}>
          {TYPES.map(([key, icon, label]) => <button key={key} type="button" aria-pressed={type === key} onClick={() => setType(key)}><Icon name={icon} size={12} /> {tr(label)}</button>)}
        </div>
        <input className="input input-filter" value={q} onChange={e => setQ(e.target.value)} placeholder={tr("Search tasks by title or #ID…")} aria-label={tr("Search tasks by title or #ID…")} />
        {results.length > 0 && <ul>{results.map(t => <li key={t.id}>
          <button type="button" className="dep-pick" disabled={busy} onClick={() => add(t.id)}>
            <span className="num cell-quiet">#{t.id}</span><span className="dep-name" dir="auto">{t.title}</span>{status(t.status)}
          </button>
        </li>)}</ul>}
        {needle && results.length === 0 && <p className="files-pop-empty">{tr("No matching tasks")}</p>}
      </div>}
      {error && <p className="xd-error" role="alert">{error}</p>}
    </div>, document.body)}
  </>;
}
