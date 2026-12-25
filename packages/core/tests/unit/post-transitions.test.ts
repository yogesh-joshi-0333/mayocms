import { describe, expect, it } from 'vitest';
import { POST_STATUSES, canTransitionStatus, checkStatusChange } from '../../src/server/services/content/content-rules.js';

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
  it('every file that updates posts must use checkStatusChange unless allowlisted', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(__dirname, '../../src/server');
    const files = [
      'routes/content-dynamic.ts',
      'routes/wp-v2.ts',
      'services/ai/builtin-tools.ts',
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), 'utf8'), f).toContain('checkStatusChange(');
    }
    // scheduler only performs the fixed scheduled -> published transition
    const sched = readFileSync(join(root, 'services/content/scheduler.ts'), 'utf8');
    expect(sched).toContain("eq(posts.status, 'scheduled')");
  });
});

describe('hook payloads (#46)', () => {
  it('every save_post / transition_post_status emit carries actorId and source', async () => {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });
    for (const f of walk(join(__dirname, '../../src/server'))) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/emit\('(?:save_post|transition_post_status)',\s*\{[\s\S]*?\}\)/g)) {
        expect(m[0], f).toContain('actorId');
        expect(m[0], f).toContain('source');
      }
    }
  });
});

describe('checkStatusChange', () => {
  const contributor = { id: 'u1', roleId: 'contributor', permissions: ['posts:create', 'posts:update'] };
  const editor = { id: 'u2', roleId: 'editor', permissions: ['posts:publish', 'posts:update'] };
  it('rejects an invalid transition with 422 for everyone', () => {
    expect(checkStatusChange(editor, 'trash', 'published')).toEqual({ code: 'INVALID_TRANSITION', httpStatus: 422 });
  });
  it('blocks a contributor from reaching published, scheduled or private', () => {
    for (const s of ['published', 'scheduled', 'private'])
      expect(checkStatusChange(contributor, 'draft', s)).toEqual({ code: 'FORBIDDEN', httpStatus: 403 });
  });
  it('allows contributor draft<->pending and editor publishing', () => {
    expect(checkStatusChange(contributor, 'draft', 'pending')).toBeNull();
    expect(checkStatusChange(editor, 'draft', 'published')).toBeNull();
  });
});
