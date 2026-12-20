import { describe, expect, it, vi } from 'vitest';
import { hasUnsavedChanges, unloadPrompt } from '../../src/admin/editor/unsaved-guard.js';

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
});
