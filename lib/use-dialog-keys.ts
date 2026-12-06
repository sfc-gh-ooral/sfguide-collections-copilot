import { useEffect, useRef } from 'react';

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

// While `open`: Escape closes, Tab/Shift+Tab wrap inside the topmost [role="dialog"],
// focus moves into the dialog, and returns to the previously focused element on close.
export function useDialogKeys(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; });
  useEffect(() => {
    if (!open) return;
    const from = document.activeElement as HTMLElement | null;
    const dialogs = () => document.querySelectorAll<HTMLElement>('[role="dialog"]');
    const top = () => { const d = dialogs(); return d[d.length - 1]; };
    const items = (d: HTMLElement) => Array.from(d.querySelectorAll<HTMLElement>(FOCUSABLE));
    const dlg = top();
    if (dlg) {
      const first = items(dlg)[0];
      if (first) first.focus();
      else { if (!dlg.hasAttribute('tabindex')) dlg.tabIndex = -1; dlg.focus(); }
    }
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { closeRef.current(); return; }
      if (e.key !== 'Tab') return;
      const d = top();
      if (!d) return;
      const list = items(d);
      if (!list.length) { e.preventDefault(); if (!d.hasAttribute('tabindex')) d.tabIndex = -1; d.focus(); return; }
      const a = document.activeElement as HTMLElement | null;
      const f = list[0], l = list[list.length - 1];
      if (!a || !d.contains(a)) { e.preventDefault(); (e.shiftKey ? l : f).focus(); }
      else if (e.shiftKey && (a === f || a === d)) { e.preventDefault(); l.focus(); }
      else if (!e.shiftKey && a === l) { e.preventDefault(); f.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); from?.focus(); };
  }, [open]);
}
