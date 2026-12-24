import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, iframe, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** Open dialogs, oldest first. Only the top one handles the keyboard (a confirm can open over a form). */
const openDialogs: symbol[] = [];

/**
 * Keyboard behaviour every modal dialog needs (WCAG 2.1.2, 2.4.3): focus moves in, Tab stays inside,
 * Escape closes, and focus returns to the control that opened it.
 */
export function useModalKeyboard(ref: RefObject<HTMLElement | null>, onClose: () => void, closeOnEscape = true) {
  // Read while rendering: by the time effects run, an autoFocus field inside already has the focus.
  const [opener] = useState(() => document.activeElement);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const id = Symbol('dialog');
    openDialogs.push(id);
    const dialog = ref.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();

    const onKey = (e: KeyboardEvent) => {
      if (openDialogs.at(-1) !== id || e.defaultPrevented || !dialog) return;
      if (e.key === 'Escape') {
        if (!closeOnEscape || e.isComposing) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const stops = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
      const first = stops[0];
      const last = stops.at(-1);
      const active = document.activeElement;
      if (!first || !last) {
        e.preventDefault();
        dialog.focus();
      } else if (!dialog.contains(active) || (e.shiftKey ? active === first || active === dialog : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(id), 1);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [ref, opener, closeOnEscape]);
}

interface ModalProps {
  onClose: () => void;
  /** id of the visible heading; use `label` only when there is none. */
  labelledBy?: string;
  label?: string;
  role?: 'dialog' | 'alertdialog';
  /** Off for the visual editors, where Escape belongs to the element being edited. */
  closeOnEscape?: boolean;
  className: string;
  children: ReactNode;
}

/** Full-screen layer of a modal dialog. The caller renders the panel inside it. */
export function Modal({ onClose, labelledBy, label, role = 'dialog', closeOnEscape, className, children }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  useModalKeyboard(ref, onClose, closeOnEscape);
  return (
    <div ref={ref} role={role} aria-modal="true" aria-labelledby={labelledBy} aria-label={label} tabIndex={-1} className={`${className} focus:outline-none`}>
      {children}
    </div>
  );
}
