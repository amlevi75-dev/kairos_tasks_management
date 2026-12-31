import { tr } from "../i18n";
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { apiFetch, fmtDate } from "../App";
import Icon from "./Icon";

/**
 * Files of one task, opened from its list-view row: attach and download
 * without opening the task. Drawn in a portal, like CommentPopover, so the
 * list's own scrolling never clips it, and loaded only when opened.
 */
const W = 340, H = 320;
const MAX_BYTES = 20 * 1024 * 1024; // same limit as the server

const fileBase = () => window.location.port === "5173" ? "http://localhost:8000" : "";

function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Not apiFetch: that sets a JSON content type, and a form upload needs the
// browser to write its own multipart boundary.
async function upload(taskId, file) {
  if (file.size > MAX_BYTES) throw new Error(tr("File too large (max 20 MB)"));
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${fileBase()}/api/tasks/${taskId}/attachments`, {
    method: "POST", credentials: "include", body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err.detail === "string" ? tr(err.detail) : tr("Upload failed"));
  }
}

export default function AttachmentPopover({ taskId, count = 0, canEdit = true, onCountChanged }) {
  const [open, setOpen]       = useState(false);
  const [files, setFiles]     = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy]       = useState(false);
  const [error, setError]     = useState("");
  const [pos, setPos]         = useState({ top: 0, left: 0, above: false });
  const btnRef = useRef(null);
  const boxRef = useRef(null);
  const inputRef = useRef(null);

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const above = window.innerHeight - b.bottom < H && b.top > H;
    const left = Math.max(8, Math.min(b.right - W, window.innerWidth - W - 8));
    setPos({ top: above ? b.top - 6 : b.bottom + 6, left, above });
  }, []);

  const refresh = () => apiFetch(`/tasks/${taskId}/attachments`).then(rows => {
    setFiles(rows);
    if (rows.length !== count) onCountChanged?.(taskId, rows.length);
  });

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    refresh().catch(e => setError(e.message)).finally(() => setLoading(false));
  }, [open, taskId]);

  useEffect(() => {
    if (!open) return;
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

  const onPick = async e => {
    const picked = [...e.target.files];
    e.target.value = "";
    if (!picked.length) return;
    setBusy(true);
    setError("");
    const failed = [];
    for (const f of picked) {
      try { await upload(taskId, f); }
      catch (err) { failed.push(`${f.name}: ${err.message}`); }
    }
    await refresh().catch(() => {});
    setError(failed.join("\n"));
    setBusy(false);
  };

  const remove = async f => {
    if (!confirm(`${tr("Delete this attachment?")}\n${f.filename}`)) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch(`/tasks/${taskId}/attachments/${f.id}`, { method: "DELETE" });
      await refresh();
    } catch (e) {
      setError(e.message || tr("Request failed"));
    }
    setBusy(false);
  };

  const label = count ? tr(count === 1 ? "1 file" : "{n} files", { n: count })
    : canEdit ? tr("Attach File") : tr("No files attached");

  const panel = <div ref={boxRef} className="files-pop" role="dialog" aria-label={tr("Files")}
    style={{ top: pos.top, left: pos.left, width: W, transform: pos.above ? "translateY(-100%)" : undefined }}>
      <div className="files-pop-head">{tr("Files")}</div>
      {loading && !files.length
        ? <p className="files-pop-empty">{tr("Loading…")}</p>
        : files.length === 0
          ? <p className="files-pop-empty">{tr("No files attached")}</p>
          : <ul className="files-pop-list">
              {files.map(f => <li key={f.id}>
                <a href={`${fileBase()}/api/tasks/${taskId}/attachments/${f.id}/download`} download
                  aria-label={tr("Download {name}", { name: f.filename })}>
                  <Icon name="download" size={14} />
                  <span className="files-pop-text">
                    <span className="files-pop-name" dir="auto">{f.filename}</span>
                    <span className="files-pop-meta">
                      <span className="num">{fmtSize(f.size)}</span> · {f.uploader || "–"} · <span className="num">{fmtDate(f.created_at)}</span>
                    </span>
                  </span>
                </a>
                {canEdit && <button type="button" className="icon-btn" disabled={busy} onClick={() => remove(f)}
                  aria-label={tr("Delete {name}", { name: f.filename })}><Icon name="trash" size={14} /></button>}
              </li>)}
            </ul>}
      {error && <div className="files-pop-error" role="alert">{error}</div>}
      {canEdit && <>
        <input ref={inputRef} type="file" multiple hidden onChange={onPick} />
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Icon name="paperclip" size={14} /> {busy ? tr("Uploading…") : tr("Attach File")}
        </button>
      </>}
    </div>;

  return <div className="files-cell">
    <button ref={btnRef} type="button" className={`files-btn${count ? " has-files" : ""}`}
      title={label} aria-label={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(o => !o)}>
      <Icon name="paperclip" size={14} />{count > 0 && <span className="num">{count}</span>}
    </button>
    {open && createPortal(panel, document.body)}
  </div>;
}
