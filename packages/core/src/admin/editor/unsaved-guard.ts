/**
 * @module admin/editor/unsaved-guard.ts
 * @description Warn before the browser tab is closed or reloaded while the editor holds changes that are not saved.
 */
import { useEffect, useMemo, useRef } from 'react';

/** True when something changed since the last load or save. `baseline` is null until the editor has loaded. */
export function hasUnsavedChanges(baseline: string | null, current: string): boolean {
  return baseline !== null && baseline !== current;
}

/** The `beforeunload` handler: asks the browser to show its "leave site?" prompt. */
export function unloadPrompt(event: { preventDefault(): void; returnValue?: unknown }): void {
  event.preventDefault();
  event.returnValue = ''; // some browsers only prompt when this is set
}

/**
 * `snapshot` is a string that changes whenever any editable field changes. The first snapshot taken once `ready`
 * is true is the saved state; call `markSaved()` after a save or autosave, `forget()` before reloading the post.
 */
export function useUnsavedGuard(snapshot: string, ready: boolean): { markSaved: (savedSnapshot?: string) => void; forget: () => void } {
  const baseline = useRef<string | null>(null);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  if (ready && baseline.current === null) baseline.current = snapshot;

  const dirty = ready && hasUnsavedChanges(baseline.current, snapshot);
  useEffect(() => {
    if (!dirty) return;
    window.addEventListener('beforeunload', unloadPrompt);
    return () => window.removeEventListener('beforeunload', unloadPrompt);
  }, [dirty]);

  // Stable functions, so they can be used inside callbacks and effects without re-running them.
  return useMemo(
    () => ({
      markSaved: (savedSnapshot?: string) => {
        baseline.current = savedSnapshot ?? latest.current;
      },
      forget: () => {
        baseline.current = null;
      },
    }),
    [],
  );
}
