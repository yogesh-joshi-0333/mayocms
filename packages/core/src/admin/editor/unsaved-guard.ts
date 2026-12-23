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
export function useUnsavedGuard(snapshot: string, ready: boolean): { markSaved: (savedSnapshot?: string) => void; forget: () => void; isDirty: () => boolean } {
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
      forget: () => {
        baseline.current = null;
        setPageDirty(false);
      },
    }),
    [],
  );
}
