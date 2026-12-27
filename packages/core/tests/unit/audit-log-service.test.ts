import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { auditRetentionDays, runAuditRetention, appendAudit, listAudit, purgeAuditBefore, verifyAuditLog } from '../../src/server/services/audit/audit-log-service.js';

let conn: DatabaseConnection | undefined;
afterEach(() => conn?.close());
const setup = () => {
  conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  return conn.db as never;
};
const ev = (n: number) => ({ at: `2026-01-0${n}T00:00:00.000Z`, actorId: 'u1', action: 'user.role.change', targetType: 'user', targetId: `t${n}`, details: { b: n, a: [1, { z: 1, y: 2 }] } });

describe('audit log persistence', () => {
  it('appends a verifiable chain', async () => {
    const db = setup();
    for (let i = 1; i <= 4; i++) await appendAudit(db, ev(i));
    expect((await listAudit(db)).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(await verifyAuditLog(db)).toEqual({ ok: true, count: 4 });
  });

  it('detects a modified row', async () => {
    const db = setup();
    for (let i = 1; i <= 3; i++) await appendAudit(db, ev(i));
    conn!.sqlite.prepare("UPDATE audit_log SET action='x' WHERE seq=2").run();
    const res = await verifyAuditLog(db);
    expect(res).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('detects a deleted middle row', async () => {
    const db = setup();
    for (let i = 1; i <= 3; i++) await appendAudit(db, ev(i));
    conn!.sqlite.prepare('DELETE FROM audit_log WHERE seq=2').run();
    expect(await verifyAuditLog(db)).toMatchObject({ ok: false, brokenAtSeq: 3 });
  });

  it('retention purge keeps the rest verifiable and appends continue', async () => {
    const db = setup();
    for (let i = 1; i <= 4; i++) await appendAudit(db, ev(i));
    await purgeAuditBefore(db, '2026-01-03T00:00:00.000Z');
    expect((await listAudit(db)).map((e) => e.seq)).toEqual([3, 4]);
    expect(await verifyAuditLog(db)).toEqual({ ok: true, count: 2 });
    await appendAudit(db, ev(5));
    expect(await verifyAuditLog(db)).toEqual({ ok: true, count: 3 });
  });
});

describe('audit retention', () => {
  it('parses AUDIT_RETENTION_DAYS (default 365, 0 disables)', () => {
    expect(auditRetentionDays({} as never)).toBe(365);
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '30' } as never)).toBe(30);
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: '0' } as never)).toBe(0);
    expect(auditRetentionDays({ AUDIT_RETENTION_DAYS: 'abc' } as never)).toBe(365);
  });

  it('purges only entries older than the window and keeps the chain valid', async () => {
    const db = setup();
    for (let i = 1; i <= 4; i++) await appendAudit(db, ev(i));
    const cutoff = await runAuditRetention(db, new Date('2026-01-10T00:00:00.000Z'), 7);
    expect(cutoff).toBe('2026-01-03T00:00:00.000Z');
    expect((await listAudit(db)).map((e) => e.seq)).toEqual([3, 4]);
    expect(await verifyAuditLog(db)).toMatchObject({ ok: true, count: 2 });
    expect(await runAuditRetention(db, new Date(), 0)).toBeNull();
  });

  it('lists with filters: action, action prefix, actor and dates', async () => {
    const db = setup();
    await appendAudit(db, { ...ev(1), action: 'auth.login', actorId: 'u1' });
    await appendAudit(db, { ...ev(2), action: 'auth.login_failed', actorId: null });
    await appendAudit(db, { ...ev(3), action: 'plugin.installed', actorId: 'u2' });
    const seqs = async (f: object) => (await listAudit(db, f)).map((e) => e.seq);
    expect(await seqs({ action: 'plugin.installed' })).toEqual([3]);
    expect(await seqs({ action: 'auth.*' })).toEqual([1, 2]);
    expect(await seqs({ actorId: 'u2' })).toEqual([3]);
    expect(await seqs({ from: '2026-01-02T00:00:00.000Z', to: '2026-01-02T23:59:59.999Z' })).toEqual([2]);
    expect(await seqs({ action: 'auth.*', newest: true, beforeSeq: 2 })).toEqual([1]);
    expect(await seqs({ action: '%' })).toEqual([]);
  });
});
