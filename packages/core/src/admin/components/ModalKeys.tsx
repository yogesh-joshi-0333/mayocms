import { useEffect, useRef } from 'react';
import { confirmDialog, nextDialogFocus } from './Dialog';

/**
 * Put this first inside a `role="dialog"` element: it moves the focus into the dialog, keeps Tab inside it,
 * closes it on Escape and gives the focus back to the button that opened it. Escape is easy to hit by
 * accident, so it asks first once something was typed. `data-autofocus` marks the control to start on;
 * do not use autoFocus, it hides which button opened the dialog. Pass the page's `error`, so a refused
 * request is explained here and not behind the dialog. Pass `askBeforeClose={false}` when typing loses
 * nothing (a search box) or `onClose` already asks about unsaved work itself.
 */
export function ModalKeys({ onClose, error, askBeforeClose = true }: { onClose: () => void; error?: string | null | undefined; askBeforeClose?: boolean }) {
  // An error from before the dialog opened belongs to the page, not to this dialog.
  const before = useRef(error);
  if (!error) before.current = null;
  const marker = useRef<HTMLSpanElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const dialog = marker.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog) return;
    const opener = document.activeElement;
    const controls = () =>
      [...dialog.querySelectorAll<HTMLElement>('a[href], input, select, textarea, button, [tabindex]:not([tabindex="-1"])')].filter(
        (el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0
      );
    if (!dialog.contains(opener)) (dialog.querySelector<HTMLElement>('[data-autofocus]') ?? controls().find((el) => el.matches('input, select, textarea')) ?? controls()[0])?.focus();

    let typed = false;
    let asking = false;
    const onInput = () => { typed = true; };
    const onKey = async (e: KeyboardEvent) => {
      // A second dialog on top (a question, the media library) handles its own keys.
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
      if (asking || e.defaultPrevented || dialogs[dialogs.length - 1] !== dialog) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (typed && askBeforeClose) {
          asking = true;
          const ok = await confirmDialog({ title: 'Close without saving?', message: 'What you entered here is lost.', confirmText: 'Close', danger: true });
          asking = false;
          if (!ok) return;
        }
        close.current();
      } else if (e.key === 'Tab') {
        const list = controls();
        const next = nextDialogFocus(list.length, list.indexOf(document.activeElement as HTMLElement), e.shiftKey);
        if (next >= 0) {
          e.preventDefault();
          list[next]?.focus();
        }
      }
    };
    dialog.addEventListener('input', onInput);
    document.addEventListener('keydown', onKey);
    return () => {
      dialog.removeEventListener('input', onInput);
      document.removeEventListener('keydown', onKey);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <>
      <span ref={marker} hidden />
      {error && error !== before.current && (
        <div role="alert" className="mb-3 p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>
      )}
    </>
  );
}
