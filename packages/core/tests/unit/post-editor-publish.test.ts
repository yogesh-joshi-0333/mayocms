import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tomorrowLocalInput } from '../../src/shared/local-datetime';

describe('post editor: Publish button and saving a new post (QA U10, U11)', () => {
  const src = readFileSync(new URL('../../src/admin/views/PostEditorView.tsx', import.meta.url), 'utf8');
  it('has a Publish button and calls the item "Save draft" while it is a draft', () => {
    expect(src).toContain('Publish\n');
    expect(src).toContain("'Save draft'");
  });
  it('stays in the editor after the first save', () => {
    expect(src).toContain('onCreated(newId)');
    expect(readFileSync(new URL('../../src/admin/AdminApp.tsx', import.meta.url), 'utf8')).toContain('onCreated=');
  });
  it('"Scheduled" starts tomorrow at 09:00, not now', () => {
    expect(src).toContain('tomorrowLocalInput()');
    expect(tomorrowLocalInput(new Date(2026, 11, 31, 22, 15))).toBe('2027-01-01T09:00');
    expect(tomorrowLocalInput(new Date(2026, 0, 5, 3, 0))).toBe('2026-01-06T09:00');
  });
});
