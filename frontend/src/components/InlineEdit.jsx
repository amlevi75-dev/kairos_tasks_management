import DateInput from "./DateInput";
import { useState, useRef, useEffect } from "react";

/**
 * Inline-editable cell used by the list view.
 *
 * Behaviour:
 *  - text/number : click -> input. Enter commits, Escape reverts, blur commits.
 *  - select/date : click -> control. Change commits immediately.
 *  - Optimistic:  the new value shows at once; on failure it reverts and the
 *                 server's reason is shown as a tooltip + red flash. This
 *                 matters because a status change can legitimately be refused
 *                 ("2 subtasks still open"), and a silent revert looks broken.
 *  - readOnly    : renders as plain text, no affordance.
 *
 * onSave(value) must return a promise; rejecting reverts the cell.
 */
export default function InlineEdit({
  value,
  onSave,
  type = "text",          // text | number | select | date
  options = [],           // [{value,label,color}] for type="select"
  readOnly = false,
  placeholder = "—",
  render,                 // optional custom display renderer
  align = "center",        // center (list cells) | start (the task title)
  title,
  rtl,                    // true/false: the text's own direction (task title);
                          // undefined: follow the page
}) {
  const [editing, setEditing] = useState(false);
  const [draft,   setDraft]   = useState(value ?? "");
  const [busy,    setBusy]    = useState(false);
  const [error,   setError]   = useState("");
  const ref = useRef(null);

  // Keep the draft in step when the row is refreshed from the server
  useEffect(() => { if (!editing) setDraft(value ?? ""); }, [value, editing]);

  useEffect(() => {
    if (!editing || !ref.current) return;
    ref.current.focus();
    if (ref.current.select) ref.current.select();
  }, [editing]);

  const commit = async (raw) => {
    const next = raw === "" ? null : raw;
    setEditing(false);
    if (next === (value ?? null)) return;      // nothing changed

    setBusy(true); setError("");
    try {
      await onSave(next);
    } catch (e) {
      setDraft(value ?? "");                   // revert
      setError(e?.message || "Update failed");
      setTimeout(() => setError(""), 4000);
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => { setDraft(value ?? ""); setEditing(false); };
  const textDir = rtl === undefined ? undefined : (rtl ? "rtl" : "ltr");

  // ── Read-only ──────────────────────────────────────────────────────────────
  if (readOnly) {
    return (
      <div className={`ie is-readonly ie-${align}`} dir={textDir}>
        {render ? render(value) : (value || <span className="ie-empty">{placeholder}</span>)}
      </div>
    );
  }

  // ── Editing ────────────────────────────────────────────────────────────────
  if (editing) {
    const stop = e => e.stopPropagation();

    if (type === "select") {
      return (
        <select
          ref={ref}
          className="select"
          value={draft ?? ""}
          onClick={stop}
          onChange={e => commit(e.target.value)}
          onBlur={cancel}
          style={{ fontSize:12, padding:"2px 6px", width:"100%" }}
        >
          <option value="">{placeholder}</option>
          {options.map(o => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      );
    }

    if (type === "date") {
      return (
        <DateInput
          autoFocus
          className="input input-filter"
          value={draft ?? ""}
          onChange={e => commit(e.target.value)}
          onBlur={cancel}
          style={{ width:"100%" }}
        />
      );
    }

    return (
      <input
        ref={ref}
        type={type === "number" ? "number" : "text"}
        className="input"
        value={draft ?? ""}
        onClick={stop}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === "Enter")  { e.preventDefault(); commit(draft); }
          if (e.key === "Escape") { e.preventDefault(); cancel(); }
        }}
        style={{ fontSize:12, padding:"2px 6px", width:"100%",
                 direction: rtl ? "rtl" : "ltr", textAlign: rtl ? "right" : "left" }}
      />
    );
  }

  // ── Display ────────────────────────────────────────────────────────────────
  return (
    <div
      onClick={e => { e.stopPropagation(); setEditing(true); }}
      title={error || title || "Click to edit"}
      className={`ie ie-${align}${error ? " is-error" : ""}${busy ? " is-busy" : ""}`}
      dir={textDir}
    >
      {render ? render(value) : (value || <span className="ie-empty">{placeholder}</span>)}
    </div>
  );
}
