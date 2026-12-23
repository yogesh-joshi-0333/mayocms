import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmLeave, hasUnsavedChanges, setPageDirty, unloadPrompt } from '../../src/admin/editor/unsaved-guard.js';

describe('unsaved changes guard', () => {
  it('is clean until the editor has loaded, and after nothing changed', () => {
    expect(hasUnsavedChanges(null, '["draft"]')).toBe(false);
    expect(hasUnsavedChanges('["draft"]', '["draft"]')).toBe(false);
  });

  it('is dirty once a field differs from the saved state', () => {
    expect(hasUnsavedChanges('["draft"]', '["draft, edited"]')).toBe(true);
  });

  it('asks the browser to show its leave-site prompt', () => {
    const event = { preventDefault: vi.fn(), returnValue: undefined as unknown };
    unloadPrompt(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.returnValue).toBe('');
  });

  it('lets in-app navigation through without asking when nothing is unsaved', async () => {
    setPageDirty(false);
    const ask = vi.fn(() => false);
    expect(await confirmLeave(ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks before in-app navigation drops unsaved changes, and stays when the user says no', async () => {
    setPageDirty(true);
    expect(await confirmLeave(() => false)).toBe(false);
    expect(await confirmLeave(async () => true)).toBe(true);
    // Once the user agreed to leave, the next navigation does not ask again.
    const ask = vi.fn(() => false);
    expect(await confirmLeave(ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it('is checked by the admin router before it changes the page', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'AdminApp.tsx'), 'utf8');
    const navigate = src.slice(src.indexOf('const navigate = useCallback'), src.indexOf('setCurrentPath(path);'));
    expect(navigate).toContain('await confirmLeave()');
  });
});
