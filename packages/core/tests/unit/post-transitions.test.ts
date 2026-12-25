import { describe, expect, it } from 'vitest';
import { POST_STATUSES, canTransitionStatus } from '../../src/server/services/content/content-rules.js';

describe('post status transition table', () => {
  it('covers all 49 pairs', () => {
    let n = 0;
    for (const a of POST_STATUSES) for (const b of POST_STATUSES) { canTransitionStatus(a, b); n++; }
    expect(n).toBe(49);
  });
  it('same-status saves are always allowed', () => {
    for (const s of POST_STATUSES) expect(canTransitionStatus(s, s)).toBe(true);
  });
  it('trash only restores to draft or pending', () => {
    expect(POST_STATUSES.filter((t) => canTransitionStatus('trash', t)).sort()).toEqual(['draft', 'pending', 'trash']);
  });
  it('every non-trash status can move anywhere', () => {
    for (const a of POST_STATUSES.filter((x) => x !== 'trash'))
      for (const b of POST_STATUSES) expect(canTransitionStatus(a, b)).toBe(true);
  });
  it('unknown status is rejected', () => {
    expect(canTransitionStatus('bogus', 'draft')).toBe(false);
  });
});
