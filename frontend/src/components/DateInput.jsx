import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { tr } from "../i18n";

// A date field that always reads and writes dd-mm-yyyy, whatever the
// browser's language. The native <input type="date"> shows the browser
// locale's order (mm/dd/yyyy in an English browser), which cannot be changed.
//
// The value in and out stays ISO (yyyy-mm-dd, or "" for no date), and
// onChange receives an event-like { target: { value } }, so it drops in where
// a native date input was. The calendar button opens the browser's own
// picker through a hidden native input.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isoToDmy(iso) {
  const m = ISO.exec(iso || "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
}

// Accepts d-m-yyyy with -, / or . between the parts. Returns ISO, "" for an
// empty field, or null when the text is not a real date.
export function dmyToIso(text) {
  const t = (text || "").trim();
  if (!t) return "";
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export default function DateInput({
  value = "",
  onChange,
  onBlur,
  min,
  max,
  disabled,
  autoFocus,
  className = "input",
  style,
  "aria-label": ariaLabel,
  id,
}) {
  const [text, setText] = useState(isoToDmy(value));
  const [invalid, setInvalid] = useState(false);
  const nativeRef = useRef(null);
  const textRef = useRef(null);
  const wrapRef = useRef(null);

  // Follow the value when it changes from outside (e.g. a form reset).
  useEffect(() => { setText(isoToDmy(value)); setInvalid(false); }, [value]);
  useEffect(() => { if (autoFocus) textRef.current?.focus(); }, [autoFocus]);

  const emit = (iso) => {
    if (iso !== (value || "")) onChange?.({ target: { value: iso } });
  };

  const commitText = () => {
    const iso = dmyToIso(text);
    if (iso === null) { setInvalid(true); return; }
    const outOfRange = iso && ((min && iso < min) || (max && iso > max));
    if (outOfRange) { setInvalid(true); return; }
    setInvalid(false);
    setText(isoToDmy(iso));
    emit(iso);
  };

  const openPicker = () => {
    const el = nativeRef.current;
    if (!el || disabled) return;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  };

  return (
    <div
      ref={wrapRef}
      className={`date-input${invalid ? " is-invalid" : ""}`}
      style={style}
      // Blur fires for the whole field only when focus leaves it, not when it
      // moves between the text box and the calendar button.
      onBlur={e => {
        if (wrapRef.current && wrapRef.current.contains(e.relatedTarget)) return;
        commitText();
        onBlur?.(e);
      }}
      onClick={e => e.stopPropagation()}
    >
      <input
        ref={textRef}
        id={id}
        className={className}
        type="text"
        inputMode="numeric"
        dir="ltr"
        placeholder={tr("dd-mm-yyyy")}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={text}
        disabled={disabled}
        onChange={e => { setText(e.target.value); setInvalid(false); }}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); commitText(); }
        }}
      />
      <button
        type="button"
        className="date-input-btn"
        onClick={openPicker}
        disabled={disabled}
        aria-label={tr("Pick a date")}
        tabIndex={-1}
      >
        <Icon name="calendar" size={15} />
      </button>
      <input
        ref={nativeRef}
        type="date"
        className="date-input-native"
        tabIndex={-1}
        aria-hidden="true"
        value={value || ""}
        min={min}
        max={max}
        disabled={disabled}
        onChange={e => { setInvalid(false); setText(isoToDmy(e.target.value)); emit(e.target.value); textRef.current?.focus(); }}
      />
    </div>
  );
}
