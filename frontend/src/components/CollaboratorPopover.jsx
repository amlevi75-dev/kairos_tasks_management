import { tr } from "../i18n";
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { apiFetch } from "../App";
import Icon from "./Icon";

/**
 * Collaborators of one task in its list-view row: names in the cell, and a
 * tick list of project members to add or remove them without opening the task.
 * Drawn in a portal, like AttachmentPopover, so the list never clips it.
 */
const W = 280, H = 320;
const byName = (a, b) => a.display_name.localeCompare(b.display_name);

export default function CollaboratorPopover({ taskId, collaborators = [], members = [], assigneeId, canEdit = true, onChanged }) {
  const [open, setOpen]   = useState(false);
  const [q, setQ]         = useState("");
  const [busy, setBusy]   = useState(null); // id of the person being saved
  const [error, setError] = useState("");
  const [pos, setPos]     = useState({ top: 0, left: 0, above: false });
  const btnRef = useRef(null);
  const boxRef = useRef(null);

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const above = window.innerHeight - b.bottom < H && b.top > H;
    const left = Math.max(8, Math.min(b.left, window.innerWidth - W - 8));
    setPos({ top: above ? b.top - 6 : b.bottom + 6, left, above });
  }, []);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setError("");
    place();
    const onDown = e => {
      if (boxRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = e => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btnRef.current?.focus();
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, place]);

  const picked = new Set(collaborators.map(c => c.id));
  // Someone who has left the project can still be on the task: list them too,
  // so they can be removed.
  const people = [...members, ...collaborators.filter(c => !members.some(m => m.id === c.id))]
    .filter(p => p.id !== assigneeId || picked.has(p.id)).sort(byName);
  const shown = people.filter(p => p.display_name.toLowerCase().includes(q.trim().toLowerCase()));

  const toggle = async p => {
    const on = picked.has(p.id);
    setBusy(p.id);
    setError("");
    try {
      if (on) await apiFetch(`/tasks/${taskId}/collaborators/${p.id}`, { method: "DELETE" });
      else await apiFetch(`/tasks/${taskId}/collaborators`, { method: "POST", body: JSON.stringify({ user_id: p.id }) });
      onChanged?.(taskId, on ? collaborators.filter(c => c.id !== p.id)
        : [...collaborators, { id: p.id, display_name: p.display_name }].sort(byName));
    } catch (e) {
      setError(e.message || tr("Request failed"));
    }
    setBusy(null);
  };

  const names = collaborators.map(c => c.display_name).join(", ");
  const text = collaborators.length
    ? <><bdi className="collab-first">{collaborators[0].display_name}</bdi>{collaborators.length > 1 && <span className="chip chip-quiet num" dir="ltr">+{collaborators.length - 1}</span>}</>
    : <span className="cell-quiet">–</span>;
  if (!canEdit) return <span className="collab-cell" title={names || undefined}>{text}</span>;

  // The row opens the task on click and on Enter, so nothing in here may
  // bubble up to it. React sends portal events through the row as well.
  const stop = e => e.stopPropagation();
  return <>
    <button ref={btnRef} type="button" className="collab-cell" aria-haspopup="dialog" aria-expanded={open}
      title={names || tr("Add collaborators")} aria-label={names ? `${tr("Collaborators")}: ${names}` : tr("Add collaborators")}
      onClick={e => { stop(e); setOpen(v => !v); }} onKeyDown={stop}>{text}</button>
    {open && createPortal(<div ref={boxRef} className="files-pop collab-pop" role="dialog" aria-label={tr("Collaborators")} onClick={stop} onKeyDown={stop}
      style={{ top: pos.top, left: pos.left, width: W, transform: pos.above ? "translateY(-100%)" : undefined }}>
      <div className="files-pop-head">{tr("Collaborators")}</div>
      {people.length > 7 && <input className="input input-filter" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={tr("Search people…")} aria-label={tr("Search people…")} />}
      <ul>{shown.map(p => <li key={p.id}><label className="check"><input type="checkbox" checked={picked.has(p.id)} disabled={busy !== null} onChange={() => toggle(p)} /> <bdi>{p.display_name}</bdi></label></li>)}</ul>
      {shown.length === 0 && <p className="files-pop-empty">{tr("No one to add")}</p>}
      {error && <p className="xd-error" role="alert">{error}</p>}
    </div>, document.body)}
  </>;
}
