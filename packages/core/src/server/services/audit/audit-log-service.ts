/**
 * @module services/audit/audit-log-service.ts
 * @description Persistence for the tamper-evident audit log (hash chain in `audit-chain.ts`).
 * Append-only: there is no update path, and deletion is limited to the retention purge of the
 * oldest rows. Works on SQLite, PostgreSQL and MySQL.
 */
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, sql, type SQL } from 'drizzle-orm';
import { MayoDB, schemaFor, DatabaseConnection } from '../../db/client.js';

import { execAll, execGet, execRun } from '../../db/async-adapter.js';

import { sqlFor } from '../schema/model-service.js';
import {
  canonicalJson,
  chainEntry,
  verifyChain,
  type AuditEntryInput,
  type ChainedAuditEntry,
  type ChainVerification,
} from './audit-chain.js';

type Row = { seq: number; at: string; actorId: string | null; action: string; targetType: string; targetId: string | null; details: string | null; prevHash: string; hash: string };

const toEntry = (r: Row): ChainedAuditEntry => ({
  seq: Number(r.seq),
  at: r.at,
  actorId: r.actorId,
  action: r.action,
  targetType: r.targetType,
  targetId: r.targetId,
  details: r.details === null ? undefined : JSON.parse(r.details),
  prevHash: r.prevHash,
  hash: r.hash,
});

const MAX_ATTEMPTS = 5;

/**
 * Appends one entry. Two writers racing for the same `seq` hit the primary key; the loser
 * re-reads the tail and retries, so the chain never forks.
 */
export async function appendAudit(db: MayoDB, input: Omit<AuditEntryInput, 'at'> & { at?: string }): Promise<ChainedAuditEntry> {
  const { auditLog } = schemaFor(db) as unknown as { auditLog: any };
  const base: AuditEntryInput = { ...input, at: input.at ?? new Date().toISOString() };
  // Normalise details through JSON so the hashed value equals what is stored and read back.
  const normalised: AuditEntryInput = { ...base, details: base.details === undefined ? undefined : JSON.parse(canonicalJson(base.details)) };
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const tail = (await execGet<Row>((db as any).select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1))) ?? null;
    const entry = chainEntry(tail ? { seq: Number(tail.seq), hash: tail.hash } : null, normalised);
    try {
      await execRun(
        (db as any).insert(auditLog).values({
          seq: entry.seq,
          at: entry.at,
          actorId: entry.actorId,
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId,
          details: entry.details === undefined ? null : canonicalJson(entry.details),
          prevHash: entry.prevHash,
          hash: entry.hash,
        })
      );
      return entry;
    } catch (err) {
      lastErr = err; // primary-key race: retry on the new tail
    }
  }
  throw lastErr;
}

export interface AuditListOptions {
  afterSeq?: number;
  beforeSeq?: number;
  newest?: boolean;
  limit?: number;
  /** Exact action, or a prefix with a trailing `*` (`auth.*`). */
  action?: string;
  actorId?: string;
  targetId?: string;
  /** ISO times, both ends included. */
  from?: string;
  to?: string;
}

/** Oldest first, or newest first with `newest` (then `beforeSeq` gives the next page). */
export async function listAudit(db: MayoDB, opts: AuditListOptions = {}): Promise<ChainedAuditEntry[]> {
  const { auditLog } = schemaFor(db) as unknown as { auditLog: any };
  const where: SQL[] = [];
  if (opts.afterSeq !== undefined) where.push(gt(auditLog.seq, opts.afterSeq));
  else if (opts.beforeSeq !== undefined) where.push(lt(auditLog.seq, opts.beforeSeq));
  if (opts.action) {
    if (opts.action.endsWith('*')) where.push(sql`${auditLog.action} LIKE ${`${opts.action.slice(0, -1).replace(/[!%_]/g, '!$&')}%`} ESCAPE '!'`);
    else where.push(eq(auditLog.action, opts.action));
  }
  if (opts.actorId) where.push(eq(auditLog.actorId, opts.actorId));
  if (opts.targetId) where.push(eq(auditLog.targetId, opts.targetId));
  if (opts.from) where.push(gte(auditLog.at, opts.from));
  if (opts.to) where.push(lte(auditLog.at, opts.to));
  let q = (db as any).select().from(auditLog);
  if (where.length > 0) q = q.where(and(...where));
  const rows = await execAll<Row>(q.orderBy(opts.newest ? desc(auditLog.seq) : asc(auditLog.seq)).limit(Math.min(opts.limit ?? 100, 1000)));
  return rows.map(toEntry);
}

/** Names of the people in these entries, by user id. Deleted users are not in it. */
export async function auditActorNames(db: MayoDB, entries: ChainedAuditEntry[]): Promise<Record<string, string>> {
  const ids = [...new Set(entries.flatMap((e) => [e.actorId, e.targetType === 'user' ? e.targetId : null]).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return {};
  const { users } = schemaFor(db);
  const rows = await execAll(db.select({ id: users.id, username: users.username, displayName: users.displayName }).from(users).where(inArray(users.id, ids)));
  return Object.fromEntries(rows.map((u) => [u.id, u.displayName || u.username]));
}

/** The last entries, to be given back to a database that a restore puts in the place of this one. */
const CARRY_LIMIT = 10_000;

/**
 * Runs a restore and puts back the entries that are newer than the backup. The hashes depend only on the
 * entries, so they come out the same and the chain stays whole. A backup of another site is left as it is.
 */
export async function restoreKeepingAudit<T>(getDb: () => MayoDB, restore: () => Promise<T>): Promise<T> {
  const before: ChainedAuditEntry[] = [];
  while (before.length < CARRY_LIMIT) {
    const page = await listAudit(getDb(), { newest: true, beforeSeq: before.at(-1)?.seq, limit: 1000 });
    before.push(...page);
    if (page.length < 1000) break;
  }
  const result = await restore();
  try {
    const [tail] = await listAudit(getDb(), { newest: true, limit: 1 });
    const from = tail ? before.findIndex((e) => e.seq === tail.seq && e.hash === tail.hash) : before.at(-1)?.seq === 1 ? before.length : -1;
    for (const { seq: _seq, prevHash: _prev, hash: _hash, ...entry } of before.slice(0, Math.max(0, from)).reverse()) await appendAudit(getDb(), entry);
  } catch (err) {
    console.error('[audit] keeping newer entries after the restore failed:', err instanceof Error ? err.message : err);
  }
  return result;
}

/** Verifies the stored chain page by page. After a retention purge the first row's `prevHash` is the anchor. */
export async function verifyAuditLog(db: MayoDB): Promise<ChainVerification> {
  let anchor: { seq: number; hash: string } | undefined;
  let after: number | undefined;
  let total = 0;
  for (;;) {
    const page = await listAudit(db, { afterSeq: after, limit: 500 });
    if (page.length === 0) return { ok: true, count: total };
    if (after === undefined && page[0]!.seq > 1) anchor = { seq: page[0]!.seq - 1, hash: page[0]!.prevHash };
    const res = verifyChain(page, anchor);
    if (!res.ok) return { ...res, count: total + res.count };
    total += res.count;
    const last = page[page.length - 1]!;
    anchor = { seq: last.seq, hash: last.hash };
    after = last.seq;
  }
}

/** Retention: deletes entries older than `before` (ISO). The remaining chain still verifies via its anchor. */
export async function purgeAuditBefore(db: MayoDB, before: string): Promise<void> {
  const { auditLog } = schemaFor(db) as unknown as { auditLog: any };
  await execRun((db as any).delete(auditLog).where(lt(auditLog.at, before)));
}

/**
 * Best-effort append for request handlers: a failing audit write must not turn a completed admin
 * action into a 500. Failures are logged to stderr so they stay visible.
 */
export async function recordAudit(db: MayoDB, input: Omit<AuditEntryInput, 'at'>): Promise<void> {
  try {
    await appendAudit(db, input);
  } catch (err) {
    console.error('[audit] append failed:', err instanceof Error ? err.message : err);
  }
}

/** Retention choices the owner may pick in Settings (days); 0 keeps entries forever. */
export const AUDIT_RETENTION_CHOICES = [0, 30, 90, 180, 365, 730] as const;
export const DEFAULT_AUDIT_RETENTION_DAYS = 365;

/**
 * Parses the saved `audit_retention_days` setting. Only a listed choice is
 * honoured: a corrupt or hand-edited value falls back to the default, so it
 * can never silently disable purging (0) or purge almost everything.
 */
export function parseAuditRetentionDays(raw: string | number | null | undefined): number {
  const n = typeof raw === 'number' ? raw : raw == null || raw === '' ? NaN : Number(raw);
  return (AUDIT_RETENTION_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_AUDIT_RETENTION_DAYS;
}

/** Default retention for audit entries, in days (override with AUDIT_RETENTION_DAYS; 0 disables purging). */
export function auditRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.AUDIT_RETENTION_DAYS);
  return Number.isFinite(raw) && raw >= 0 && env.AUDIT_RETENTION_DAYS !== undefined && env.AUDIT_RETENTION_DAYS !== '' ? Math.floor(raw) : DEFAULT_AUDIT_RETENTION_DAYS;
}

export interface AuditRetentionPreview {
  days: number;
  /** Where the effective value came from: the environment wins over the saved setting. */
  source: 'environment' | 'setting' | 'default';
  cutoff: string | null;
  total: number;
  expired: number;
  oldestAt: string | null;
  newestAt: string | null;
}

/**
 * Effective retention for this site: AUDIT_RETENTION_DAYS when the host set
 * it, else the owner's saved setting, else the default. The source is named
 * so the admin screen can say why changing the setting would not take effect.
 */
export async function effectiveAuditRetention(
  db: MayoDB,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ days: number; source: AuditRetentionPreview['source'] }> {
  if (env.AUDIT_RETENTION_DAYS !== undefined && env.AUDIT_RETENTION_DAYS !== '') {
    return { days: auditRetentionDays(env), source: 'environment' };
  }
  try {
    const { siteSettings } = schemaFor(db);
    const row = await execGet<{ value: string }>(
      db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'audit_retention_days')),
    );
    if (row) return { days: parseAuditRetentionDays(row.value), source: 'setting' };
  } catch {
    /* settings table not ready yet (before setup): the default applies */
  }
  return { days: DEFAULT_AUDIT_RETENTION_DAYS, source: 'default' };
}

/** Counts what a retention purge would delete, without deleting anything. */
export async function previewAuditRetention(
  db: MayoDB,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AuditRetentionPreview> {
  const { days, source } = await effectiveAuditRetention(db, env);
  const cutoff = days > 0 ? new Date(now.getTime() - days * 86_400_000).toISOString() : null;
  const { auditLog } = schemaFor(db);
  const count = async (where?: SQL): Promise<number> => {
    const q = db.select({ n: sql<number>`count(*)` }).from(auditLog);
    const rows = await execAll<{ n: number | string }>(where ? q.where(where) : q);
    return Number(rows[0]?.n ?? 0);
  };
  const edge = async (dir: 'asc' | 'desc'): Promise<string | null> => {
    const rows = await execAll<{ at: string }>(
      db.select({ at: auditLog.at }).from(auditLog).orderBy(dir === 'asc' ? asc(auditLog.at) : desc(auditLog.at)).limit(1),
    );
    return rows[0]?.at ?? null;
  };
  return {
    days,
    source,
    cutoff,
    total: await count(),
    expired: cutoff ? await count(lt(auditLog.at, cutoff)) : 0,
    oldestAt: await edge('asc'),
    newestAt: await edge('desc'),
  };
}

/** Runs the purge now and reports how many entries went (preview counted first). */
export async function runAuditRetentionCounted(
  db: MayoDB,
  now: Date = new Date(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<AuditRetentionPreview & { purged: number }> {
  const preview = await previewAuditRetention(db, now, env);
  if (!preview.cutoff || preview.expired === 0) return { ...preview, purged: 0 };
  await purgeAuditBefore(db, preview.cutoff);
  return { ...preview, purged: preview.expired, total: preview.total - preview.expired, expired: 0 };
}

/** Purges entries past retention. Returns the cutoff used, or null when retention is disabled. */
export async function runAuditRetention(db: MayoDB, now: Date = new Date(), days: number = auditRetentionDays()): Promise<string | null> {
  if (days <= 0) return null;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  await purgeAuditBefore(db, cutoff);
  return cutoff;
}

/** Daily retention sweep for the background process. Returns a stop function. */
export function startAuditRetention(getDb: () => MayoDB, intervalMs: number = 24 * 60 * 60 * 1000): () => void {
  const sweep = () => {
    try {
      const db = getDb();
      void effectiveAuditRetention(db)
        .then(({ days }) => runAuditRetention(db, new Date(), days))
        .catch((err) => console.error('[audit] retention failed:', err instanceof Error ? err.message : err));
    } catch {
      // Database not created yet (before setup).
    }
  };
  const first = setTimeout(sweep, 60_000);
  first.unref();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}

const auditPermissionReady = new WeakSet<DatabaseConnection>();

/** For tests: forget that the check ran for this connection. */
export function resetAuditPermissionCheck(conn: DatabaseConnection): void {
  auditPermissionReady.delete(conn);
}

/** Sites made before audit:read existed: add the permission and give it to every role that could manage users, so nobody loses the view. */
export async function ensureAuditPermission(conn: DatabaseConnection): Promise<void> {
  if (auditPermissionReady.has(conn)) return;
  const sql = sqlFor(conn);
  const has = async (text: string, params: unknown[]) => (await sql.all(text, params)).length > 0;
  const addIfMissing = async (check: string, checkParams: unknown[], insert: string, params: unknown[]) => {
    if (await has(check, checkParams)) return;
    try {
      await sql.run(insert, params);
    } catch (err) {
      if (!(await has(check, checkParams))) throw err;
    }
  };
  if (!(await has('SELECT 1 AS x FROM permissions WHERE id = ?', ['audit:read']))) {
    await addIfMissing('SELECT 1 AS x FROM permissions WHERE id = ?', ['audit:read'], 'INSERT INTO permissions (id, description) VALUES (?, ?)', ['audit:read', 'Read, check and export the audit log']);
    const holders = (await sql.all('SELECT role_id FROM role_permissions WHERE permission_id = ?', ['users:manage'])) as Array<{ role_id: string }>;
    for (const { role_id } of holders) {
      await addIfMissing('SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?', [role_id, 'audit:read'], 'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role_id, 'audit:read']);
    }
  }
  auditPermissionReady.add(conn);
}
