import { describe, expect, it } from 'vitest';
import { readPoolSettings } from '../../src/server/db/pool-settings.js';
import { createPostgresDatabase } from '../../src/server/db/postgres-client.js';

describe('database connection settings from the environment', () => {
  it('keeps the old defaults when nothing is set', () => {
    expect(readPoolSettings({})).toEqual({ max: 20, connectTimeoutMs: 5000, statementTimeoutMs: 0, ssl: undefined });
  });

  it('reads pool size, timeouts and ssl mode', () => {
    const s = readPoolSettings({
      DATABASE_POOL_MAX: '5',
      DATABASE_CONNECT_TIMEOUT_MS: '8000',
      DATABASE_STATEMENT_TIMEOUT_MS: '15000',
      DATABASE_SSL: 'verify',
    });
    expect(s).toEqual({ max: 5, connectTimeoutMs: 8000, statementTimeoutMs: 15000, ssl: { rejectUnauthorized: true } });
    expect(readPoolSettings({ DATABASE_SSL: 'require' }).ssl).toEqual({ rejectUnauthorized: false });
    expect(readPoolSettings({ DATABASE_SSL: 'disable' }).ssl).toBe(false);
  });

  it('refuses bad values with a message that names the setting', () => {
    expect(() => readPoolSettings({ DATABASE_POOL_MAX: '0' })).toThrow('DATABASE_POOL_MAX');
    expect(() => readPoolSettings({ DATABASE_POOL_MAX: 'many' })).toThrow('DATABASE_POOL_MAX');
    expect(() => readPoolSettings({ DATABASE_CONNECT_TIMEOUT_MS: '-1' })).toThrow('DATABASE_CONNECT_TIMEOUT_MS');
    expect(() => readPoolSettings({ DATABASE_STATEMENT_TIMEOUT_MS: 'x' })).toThrow('DATABASE_STATEMENT_TIMEOUT_MS');
    expect(() => readPoolSettings({ DATABASE_SSL: 'maybe' })).toThrow('DATABASE_SSL');
  });

  it('passes the settings to the PostgreSQL pool', () => {
    let seen: Record<string, unknown> = {};
    createPostgresDatabase(
      'postgresql://user:pass@db.example:5432/mayo',
      (config) => {
        seen = config as unknown as Record<string, unknown>;
        return { query: async () => ({ rows: [] }), end: async () => {} };
      },
      { DATABASE_POOL_MAX: '7', DATABASE_STATEMENT_TIMEOUT_MS: '9000', DATABASE_SSL: 'require' }
    );
    expect(seen.max).toBe(7);
    expect(seen.statement_timeout).toBe(9000);
    expect(seen.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('never puts the password in a settings error', () => {
    try {
      readPoolSettings({ DATABASE_URL: 'postgresql://u:topsecret@h/db', DATABASE_POOL_MAX: '0' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('topsecret');
    }
  });
});
