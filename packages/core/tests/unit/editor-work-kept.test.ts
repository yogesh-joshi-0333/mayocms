import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { AUTOSAVE_UNSENT_FIELDS, allowBackNavigation, mergeSavedSnapshot, setPageDirty } from '../../src/admin/editor/unsaved-guard.js';
import { ErrorBoundary } from '../../src/admin/components/ErrorBoundary.js';

const field = (over: Record<number, unknown>) => {
  const a: unknown[] = ['t', 's', '', '', '', null, null, 'draft', 'public', false, null, null, [], {}, [], 'en'];
  for (const [i, v] of Object.entries(over)) a[Number(i)] = v;
  return JSON.stringify(a);
};

describe('autosave only marks what it sent', () => {
  it('keeps share image, status, visibility, sticky and date unsaved', () => {
    const baseline = field({});
    const sent = field({ 0: 'new title', 5: 'og.png', 8: 'members', 9: true, 10: '2027-01-01' });
    const saved = JSON.parse(mergeSavedSnapshot(baseline, sent, AUTOSAVE_UNSENT_FIELDS)) as unknown[];
    expect(saved[0]).toBe('new title');
    expect(saved[5]).toBeNull();
    expect(saved[8]).toBe('public');
    expect(saved[9]).toBe(false);
    expect(saved[10]).toBeNull();
    expect(mergeSavedSnapshot(saved && JSON.stringify(saved), sent, AUTOSAVE_UNSENT_FIELDS)).not.toBe(sent);
  });
  it('the timer does not start again with every key press', () => {
    const src = readFileSync(join(__dirname, '../../src/admin/views/PostEditorView.tsx'), 'utf8');
    const start = src.indexOf('const canAutosave');
    const deps = src.slice(start, src.indexOf('handleSave = async', start)).match(/\}, \[([^\]]*)\]\);/)?.[1] ?? 'missing';
    expect(deps).not.toMatch(/title|contentBlocks|excerpt/);
  });
});

describe('Back button', () => {
  it('asks when work is unsaved and restores the address on "stay"', async () => {
    setPageDirty(true);
    const restore = vi.fn();
    expect(await allowBackNavigation(restore, () => false)).toBe(false);
    expect(restore).toHaveBeenCalled();
    expect(await allowBackNavigation(restore, () => true)).toBe(true);
    setPageDirty(false);
  });
  it('does not ask when nothing is unsaved', async () => {
    setPageDirty(false);
    const ask = vi.fn(() => false);
    expect(await allowBackNavigation(() => undefined, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
  it('the admin listens to the Back button through the guard', () => {
    expect(readFileSync(join(__dirname, '../../src/admin/AdminApp.tsx'), 'utf8')).toContain('allowBackNavigation');
  });
});

describe('error boundary', () => {
  it('shows a message and a reload button instead of a white page', () => {
    const b = new ErrorBoundary({ children: null });
    expect(b.render()).toBeNull();
    b.state = ErrorBoundary.getDerivedStateFromError(new Error('boom'));
    const html = renderToStaticMarkup(b.render() as never);
    expect(html).toContain('This screen stopped working');
    expect(html).toContain('Reload the page');
  });
  it('wraps every admin screen', () => {
    expect(readFileSync(join(__dirname, '../../src/admin/AdminApp.tsx'), 'utf8')).toContain('<ErrorBoundary');
  });
});
