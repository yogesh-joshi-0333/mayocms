import { describe, expect, it } from 'vitest';
import { classifySaveProblem, draftDiffers, draftKey, dropAllDrafts, dropDraft, keepDraft, readDraft, saveProblemMessage, type LocalDraft } from '../../src/admin/editor/local-draft';

function memory() {
  const data = new Map<string, string>();
  return {
    setItem: (k: string, v: string) => void data.set(k, v),
    getItem: (k: string) => data.get(k) ?? null,
    removeItem: (k: string) => void data.delete(k),
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
  };
}
const draft: LocalDraft = { title: 'Hello', slug: '', excerpt: '', seoTitle: '', seoDescription: '', contentBlocks: [{ type: 'paragraph' }], customFields: {}, savedAt: 1_000 };

describe('local draft (U7)', () => {
  it('keeps and reads a draft, and forgets it', () => {
    const s = memory();
    const key = draftKey('post', undefined);
    expect(key).toBe('mayo:draft:post:new');
    expect(keepDraft(key, draft, s)).toBe(true);
    expect(readDraft(key, 2_000, s)?.title).toBe('Hello');
    dropDraft(key, s);
    expect(readDraft(key, 2_000, s)).toBeNull();
  });
  it('forgets every kept draft but nothing else when someone signs out', () => {
    const s = memory();
    keepDraft(draftKey('post', 'a'), draft, s);
    keepDraft(draftKey('page', undefined), draft, s);
    s.setItem('other:key', 'x');
    dropAllDrafts(s);
    expect(readDraft(draftKey('post', 'a'), 2_000, s)).toBeNull();
    expect(readDraft(draftKey('page', undefined), 2_000, s)).toBeNull();
    expect(s.getItem('other:key')).toBe('x');
  });
  it('drops drafts older than 14 days and damaged ones', () => {
    const s = memory();
    keepDraft('k', draft, s);
    expect(readDraft('k', 1_000 + 15 * 24 * 3600 * 1000, s)).toBeNull();
    s.setItem('k', '{not json');
    expect(readDraft('k', 2_000, s)).toBeNull();
  });
  it('survives a browser that refuses to store', () => {
    expect(keepDraft('k', draft, { setItem: () => { throw new Error('quota'); } })).toBe(false);
  });
  it('detects different text', () => {
    const { savedAt: _s, ...same } = draft;
    expect(draftDiffers(draft, same)).toBe(false);
    expect(draftDiffers(draft, { ...same, title: 'Other' })).toBe(true);
  });
  it('says what went wrong in plain words', () => {
    expect(classifySaveProblem(new Error('x'), 'AUTH_UNAUTHORIZED', 401)).toBe('signed-out');
    expect(classifySaveProblem(new TypeError('Failed to fetch'))).toBe('offline');
    expect(classifySaveProblem(new Error('Title is required'), 'X', 400)).toBe('other');
    expect(saveProblemMessage('offline', 'f')).not.toMatch(/fetch/i);
    expect(saveProblemMessage('signed-out', 'f')).toMatch(/Sign in again/);
    expect(saveProblemMessage('other', 'Title is required')).toBe('Title is required');
  });
});
