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

describe('status write guard (#46)', () => {
  it('every file that updates posts must use canTransitionStatus unless allowlisted', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '../../src/server');
    const files = [
      'routes/content-dynamic.ts',
      'routes/wp-v2.ts',
      'services/ai/builtin-tools.ts',
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), 'utf8'), f).toContain('canTransitionStatus(');
    }
    // scheduler only performs the fixed scheduled -> published transition
    const sched = readFileSync(join(root, 'services/content/scheduler.ts'), 'utf8');
    expect(sched).toContain("eq(posts.status, 'scheduled')");
  });
});
