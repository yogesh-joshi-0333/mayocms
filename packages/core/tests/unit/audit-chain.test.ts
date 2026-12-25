import { describe, it, expect } from 'vitest';
import {
  GENESIS_HASH,
  canonicalJson,
  chainEntry,
  verifyChain,
  type ChainedAuditEntry,
  type AuditEntryInput,
} from '../../src/server/services/audit/audit-chain.js';

const mk = (n: number): AuditEntryInput => ({
  at: `2026-01-0${n}T00:00:00.000Z`,
  actorId: 'u1',
  action: 'user.role.change',
  targetType: 'user',
  targetId: `t${n}`,
  details: { before: 'author', after: 'editor', n },
});

function build(count: number): ChainedAuditEntry[] {
  const out: ChainedAuditEntry[] = [];
  for (let i = 1; i <= count; i++) out.push(chainEntry(out[out.length - 1] ?? null, mk(i)));
  return out;
}

describe('audit chain', () => {
  it('canonicalJson ignores key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('first entry anchors to genesis and chain verifies', () => {
    const c = build(4);
    expect(c[0]!.prevHash).toBe(GENESIS_HASH);
    expect(c.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(verifyChain(c)).toEqual({ ok: true, count: 4 });
  });

  it('detects a modified entry', () => {
    const c = build(3);
    c[1] = { ...c[1]!, details: { before: 'author', after: 'admin' } };
    const r = verifyChain(c);
    expect(r).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('detects a deleted middle entry and reorder', () => {
    const c = build(4);
    expect(verifyChain([c[0]!, c[2]!, c[3]!])).toMatchObject({ ok: false, brokenAtSeq: 3 });
    expect(verifyChain([c[1]!, c[0]!])).toMatchObject({ ok: false });
  });

  it('verifies a retention-purged tail using an anchor', () => {
    const c = build(5);
    expect(verifyChain(c.slice(2), { seq: c[1]!.seq, hash: c[1]!.hash })).toEqual({ ok: true, count: 3 });
    expect(verifyChain(c.slice(2))).toMatchObject({ ok: false });
  });
});
