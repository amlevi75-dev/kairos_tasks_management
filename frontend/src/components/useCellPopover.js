import { useState, useEffect, useRef, useCallback } from "react";

/**
 * Open/close and placement for a popover hung on a list-view cell. The box is
 * drawn in a portal, so it follows its button on scroll and resize. A click
 * outside or Escape calls onDismiss(reason), which defaults to closing it.
 */
export default function useCellPopover(width, height, onDismiss) {
  const [open, setOpen] = useState(false);
  const [pos, setPos]   = useState({ top: 0, left: 0, above: false });
  const btnRef = useRef(null);
  const boxRef = useRef(null);
  const dismissRef = useRef(null);
  dismissRef.current = onDismiss || (() => setOpen(false));

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const above = window.innerHeight - b.bottom < height && b.top > height;
    const left = Math.max(8, Math.min(b.left, window.innerWidth - width - 8));
    setPos({ top: above ? b.top - 6 : b.bottom + 6, left, above });
  }, [width, height]);

  useEffect(() => {
    if (!open) return;
    place();
    const onDown = e => {
      if (boxRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      dismissRef.current("outside");
    };
    const onKey = e => {
      if (e.key !== "Escape") return;
      dismissRef.current("escape");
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

  const style = { top: pos.top, left: pos.left, width, transform: pos.above ? "translateY(-100%)" : undefined };
  return { open, setOpen, btnRef, boxRef, style };
}
