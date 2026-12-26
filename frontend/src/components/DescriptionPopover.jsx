import { tr } from "../i18n";
import { useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";
import RichTextEditor from "./RichTextEditor";
import useCellPopover from "./useCellPopover";

/**
 * Description of one task in its list-view row: the start of the text in the
 * cell, the formatted text in a popover. Clicking outside saves, like the other
 * cells do; Escape or Cancel drops the change. A failed save stays open so the
 * text is not lost.
 */
export default function DescriptionPopover({ value, preview, canEdit = true, onSave }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    if (busy) return;
    if (!canEdit || draft === (value || "")) return setOpen(false);
    setBusy(true);
    setError("");
    try {
      await onSave(draft || null);
      setOpen(false);
    } catch (e) {
      setError(e.message || tr("Request failed"));
    }
    setBusy(false);
  };
  const { open, setOpen, btnRef, boxRef, style } = useCellPopover(380, 340, why => why === "escape" ? setOpen(false) : save());
  const toggle = () => {
    if (open) return save();
    setDraft(value || "");
    setError("");
    setOpen(true);
  };
  const label = tr(canEdit && !preview ? "Add description" : "Description");
  return <>
    <button ref={btnRef} type="button" className="collab-cell" aria-haspopup="dialog" aria-expanded={open} title={preview || label} aria-label={label} onClick={toggle}>
      {preview ? <bdi className="collab-first">{preview}</bdi> : <span className="cell-quiet">–</span>}
    </button>
    {open && createPortal(<div ref={boxRef} className="files-pop desc-pop" role="dialog" aria-label={tr("Description")} style={style}>
      <div className="files-pop-head">{tr("Description")}</div>
      <div className="desc-body"><RichTextEditor value={canEdit ? draft : value} onChange={setDraft} placeholder={canEdit ? tr("Add more details…") : "–"} readOnly={!canEdit} /></div>
      {error && <p className="xd-error" role="alert"><Icon name="blocked" size={12} /> {error}</p>}
      {canEdit && <div className="views-popover-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={save}>{busy ? tr("Saving…") : tr("Save")}</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setOpen(false)}>{tr("Cancel")}</button>
      </div>}
    </div>, document.body)}
  </>;
}
