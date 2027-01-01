/**
 * @module admin/editor/unsaved-guard.ts
 * @description Warn before the browser tab is closed or reloaded while the editor holds changes that are not saved.
 */
import { useEffect, useMemo, useRef } from 'react';
import { confirmDialog } from '../components/Dialog';

/** True when something changed since the last load or save. `baseline` is null until the editor has loaded. */
export function hasUnsavedChanges(baseline: string | null, current: string): boolean {
  return baseline !== null && baseline !== current;
}

/** The `beforeunload` handler: asks the browser to show its "leave site?" prompt. */
export function unloadPrompt(event: { preventDefault(): void; returnValue?: unknown }): void {
  event.preventDefault();
  event.returnValue = ''; // some browsers only prompt when this is set
}

/** Positions in the editor snapshot that the background autosave does not send: share image, status, visibility, sticky, date. */
export const AUTOSAVE_UNSENT_FIELDS: readonly number[] = [5, 7, 8, 9, 10];

/**
 * The snapshot to treat as saved after an autosave: the fields that were sent take their new value,
 * the others keep the old saved value, so they still count as unsaved.
 */
export function mergeSavedSnapshot(baseline: string | null, sent: string, unsent: readonly number[]): string {
  if (baseline === null) return sent;
  try {
    const old = JSON.parse(baseline) as unknown[];
    const next = JSON.parse(sent) as unknown[];
    if (!Array.isArray(old) || !Array.isArray(next)) return sent;
    for (const i of unsent) if (i < next.length && i < old.length) next[i] = old[i];
    return JSON.stringify(next);
  } catch {
    return sent;
  }
}

/**
 * Back and Forward buttons change the address before the app can ask. When the user does not want to leave,
 * `restore` puts the old address back. Resolves true when the app may show the new page.
 */
export async function allowBackNavigation(restore: () => void, ask?: Parameters<typeof confirmLeave>[0]): Promise<boolean> {
  if (await confirmLeave(ask)) return true;
  restore();
  return false;
}

/** True while an editor on the page holds unsaved changes. Set by `useUnsavedGuard`, read by `confirmLeave`. */
let pageIsDirty = false;

/** Record whether the page holds unsaved changes (used by the hook; exported for tests). */
export function setPageDirty(dirty: boolean): void {
  pageIsDirty = dirty;
}

/**
 * In-app navigation does not fire `beforeunload`, so the admin router calls this first.
 * Resolves true when it is fine to leave: nothing unsaved, or the user agreed to discard the changes.
 * The question uses the admin's own dialog (the browser's `confirm` is not allowed in the admin).
 */
export async function confirmLeave(
  ask: (message: string) => Promise<boolean> | boolean = (message) =>
    confirmDialog({ title: 'Unsaved changes', message, confirmText: 'Leave', danger: true }),
): Promise<boolean> {
  if (!pageIsDirty) return true;
  if (!(await ask('You have unsaved changes. Leave this page and lose them?'))) return false;
  pageIsDirty = false;
  return true;
}

/**
 * `snapshot` is a string that changes whenever any editable field changes. The first snapshot taken once `ready`
 * is true is the saved state; call `markSaved()` after a save or autosave, `forget()` before reloading the post.
 */
export function useUnsavedGuard(snapshot: string, ready: boolean): { markSaved: (savedSnapshot?: string) => void; forget: () => void; isDirty: () => boolean; baseline: () => string | null } {
  const baseline = useRef<string | null>(null);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  if (ready && baseline.current === null) baseline.current = snapshot;

  const dirty = ready && hasUnsavedChanges(baseline.current, snapshot);
  useEffect(() => {
    if (!dirty) return;
    setPageDirty(true);
    window.addEventListener('beforeunload', unloadPrompt);
    return () => {
      setPageDirty(false);
      window.removeEventListener('beforeunload', unloadPrompt);
    };
  }, [dirty]);

  // Stable functions, so they can be used inside callbacks and effects without re-running them.
  return useMemo(
    () => ({
      markSaved: (savedSnapshot?: string) => {
        baseline.current = savedSnapshot ?? latest.current;
        if (baseline.current === latest.current) setPageDirty(false);
      },
      isDirty: () => hasUnsavedChanges(baseline.current, latest.current),
      baseline: () => baseline.current,
      forget: () => {
        baseline.current = null;
        setPageDirty(false);
        // The person already chose to leave: the browser must not ask a second time.
        window.removeEventListener('beforeunload', unloadPrompt);
      },
    }),
    [],
  );
}

/**
 * The same guard for a form that opens inside a list page: `draft` is null while it is closed.
 * Returns a function that opens another draft or closes the form (null), and asks first when typed work would be lost.
 * After a save, set the draft to null directly.
 */
export function useDraftGuard<T>(draft: T | null, setDraft: (next: T | null) => void): (next: T | null) => Promise<void> {
  const open = draft !== null;
  const guard = useUnsavedGuard(JSON.stringify(draft), open);
  useEffect(() => {
    if (!open) guard.forget();
  }, [open, guard]);
  return async (next) => {
    if (!(await confirmLeave())) return;
    guard.forget();
    setDraft(next);
  };
}
