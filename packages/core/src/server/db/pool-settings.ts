/**
 * @module db/pool-settings.ts
 * @description Connection pool settings for PostgreSQL and MySQL, read from the environment:
 * DATABASE_POOL_MAX, DATABASE_CONNECT_TIMEOUT_MS, DATABASE_STATEMENT_TIMEOUT_MS (0 = off) and
 * DATABASE_SSL (`disable`, `require` = encrypted, `verify` = encrypted and certificate checked).
 * Error messages name the setting only; they never contain the connection URL or password.
 */

export interface PoolSettings {
  max: number;
  connectTimeoutMs: number;
  /** 0 = no limit. Applied to PostgreSQL (`statement_timeout`). */
  statementTimeoutMs: number;
  /** `undefined` = leave it to the connection URL. */
  ssl: false | { rejectUnauthorized: boolean } | undefined;
}

function readInt(env: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

export function readPoolSettings(env: Record<string, string | undefined> = process.env): PoolSettings {
  const mode = env.DATABASE_SSL?.trim().toLowerCase();
  let ssl: PoolSettings['ssl'];
  if (!mode) ssl = undefined;
  else if (mode === 'disable') ssl = false;
  else if (mode === 'require') ssl = { rejectUnauthorized: false };
  else if (mode === 'verify') ssl = { rejectUnauthorized: true };
  else throw new Error('DATABASE_SSL must be disable, require or verify.');
  return {
    max: readInt(env, 'DATABASE_POOL_MAX', 20, 1, 200),
    connectTimeoutMs: readInt(env, 'DATABASE_CONNECT_TIMEOUT_MS', 5_000, 100, 120_000),
    statementTimeoutMs: readInt(env, 'DATABASE_STATEMENT_TIMEOUT_MS', 0, 0, 3_600_000),
    ssl,
  };
}
