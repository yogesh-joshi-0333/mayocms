/**
 * @module services/db/db-diagnostics.ts
 * @description What the admin needs to see when the database is slow or sick (#154, DB-OBS): engine, version,
 * how long one query takes, pool and slow-query settings, and row counts of a few tables.
 * Never returns the connection URL, a password or any row content.
 */
import { sql } from 'drizzle-orm';
import type { DatabaseConnection } from '../../db/client.js';
import { readPoolSettings } from '../../db/pool-settings.js';
import { getEnvConfig } from '../../config/env.js';
import { readSlowQueryMs } from '../../db/slow-query-log.js';

export interface DbDiagnostics {
  dialect: 'sqlite' | 'postgres' | 'mysql';
  version: string | null;
  /** Time of one `SELECT 1`, in milliseconds. `null` when the database did not answer. */
  latencyMs: number | null;
  ok: boolean;
  pool: { max: number; connectTimeoutMs: number; statementTimeoutMs: number; ssl: 'default' | 'off' | 'encrypted' | 'verified' } | null;
  slowQueryMs: number;
  tables: Array<{ name: string; rows: number | null }>;
}

/** Fixed names only: nothing from a request reaches the SQL. */
const COUNTED_TABLES = ['users', 'posts', 'media_assets', 'background_jobs', 'audit_log'] as const;

async function rows(conn: DatabaseConnection, text: string): Promise<Array<Record<string, unknown>>> {
  if (conn.sqlite) return (conn.db as unknown as { all: (q: unknown) => Array<Record<string, unknown>> }).all(sql.raw(text));
  if (conn.mysql) {
    const [out] = await conn.mysql.pool.query(text);
    return Array.isArray(out) ? (out as Array<Record<string, unknown>>) : [];
  }
  return (await conn.postgres!.pool.query(text)).rows as Array<Record<string, unknown>>;
}

export async function getDbDiagnostics(conn: DatabaseConnection, env: Record<string, string | undefined> = process.env): Promise<DbDiagnostics> {
  let pool: DbDiagnostics['pool'] = null;
  let slowQueryMs = 0;
  try {
    const p = readPoolSettings(env);
    pool = {
      max: p.max,
      connectTimeoutMs: p.connectTimeoutMs,
      statementTimeoutMs: p.statementTimeoutMs,
      ssl: p.ssl === undefined ? 'default' : p.ssl === false ? 'off' : p.ssl.rejectUnauthorized ? 'verified' : 'encrypted',
    };
    slowQueryMs = env === process.env ? getEnvConfig().DATABASE_LOG_SLOW_MS : readSlowQueryMs(env);
  } catch { /* a wrong setting is reported by `mayo doctor`; the page still opens */ }

  let latencyMs: number | null = null;
  let version: string | null = null;
  try {
    const started = Date.now();
    await rows(conn, 'SELECT 1 AS one');
    latencyMs = Date.now() - started;
    const versionSql = conn.dialect === 'sqlite' ? 'SELECT sqlite_version() AS v' : conn.dialect === 'mysql' ? 'SELECT version() AS v' : 'SHOW server_version';
    const row = (await rows(conn, versionSql))[0];
    const raw = row ? Object.values(row)[0] : null;
    version = typeof raw === 'string' ? raw.slice(0, 60) : null;
  } catch {
    latencyMs = null;
  }

  const tables: DbDiagnostics['tables'] = [];
  for (const name of COUNTED_TABLES) {
    try {
      const quoted = conn.dialect === 'mysql' ? `\`${name}\`` : `"${name}"`;
      const row = (await rows(conn, `SELECT count(*) AS c FROM ${quoted}`))[0];
      tables.push({ name, rows: row ? Number(row.c) : null });
    } catch {
      tables.push({ name, rows: null });
    }
  }
  return { dialect: conn.dialect, version, latencyMs, ok: latencyMs !== null, pool, slowQueryMs, tables };
}
