import { describe, expect, it } from 'vitest';
import { diffBlocks, parseRevisionsPerPost } from '../../src/server/services/content/revision-service.js';

describe('revision diff and limit', () => {
  it('parses the revision limit with safe defaults', () => {
    expect(parseRevisionsPerPost(undefined)).toBe(50);
    expect(parseRevisionsPerPost('abc')).toBe(50);
    expect(parseRevisionsPerPost('-3')).toBe(50);
    expect(parseRevisionsPerPost('0')).toBe(0);
    expect(parseRevisionsPerPost('9999')).toBe(500);
  });

  it('marks only the changed block when blocks have ids', () => {
    const a = [{ id: '1', type: 'p', text: 'x' }, { id: '2', type: 'p', text: 'y' }];
    const b = [{ id: '1', type: 'p', text: 'x' }, { id: '2', type: 'p', text: 'z' }, { id: '3', type: 'p', text: 'n' }];
    expect(diffBlocks(a, b).map((d) => d.status)).toEqual(['unchanged', 'changed', 'added']);
    expect(diffBlocks(b, a).map((d) => d.status)).toEqual(['unchanged', 'changed', 'removed']);
  });

  it('falls back to positions without ids', () => {
    expect(diffBlocks([{ t: 1 }, { t: 2 }], [{ t: 1 }]).map((d) => d.status)).toEqual(['unchanged', 'removed']);
  });
});
