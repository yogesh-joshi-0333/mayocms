import { describe, expect, it } from 'vitest';
import { EnvSchema } from '../../src/server/config/env.js';
import { instrumentSlowQueries } from '../../src/server/db/slow-query-log.js';
import { maxActivePlugins, pluginFilesMaxBytes, pluginStorageMaxBytes } from '../../src/server/services/plugins/plugin-limits.js';
import { getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { SERVER_SETTING_GROUPS } from '../../src/server/services/system/server-settings.js';

// Round 20 settings/ops17: plugin limits and the slow-query log threshold
// as server settings (environment-only before, read from process.env
// directly), doctor warnings for both, and limit gauges in metrics.
describe('core r20 settings/ops17 (unit)', () => {
  it('plugin limits and slow-query threshold are server settings with today\'s defaults', () => {
    const fields = SERVER_SETTING_GROUPS.flatMap((g) => g.fields.map((f) => ({ group: g.id, ...f })));
    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
    expect(byKey.MAYO_MAX_ACTIVE_PLUGINS).toMatchObject({ group: 'plugins', type: 'number' });
    expect(byKey.MAYO_PLUGIN_STORAGE_MAX_MB).toMatchObject({ group: 'plugins', type: 'number' });
    expect(byKey.MAYO_PLUGIN_FILES_MAX_MB).toMatchObject({ group: 'plugins', type: 'number' });
    expect(byKey.DATABASE_LOG_SLOW_MS).toMatchObject({ group: 'database', type: 'number' });
    const defaults = EnvSchema.parse({});
    expect(defaults.MAYO_MAX_ACTIVE_PLUGINS).toBe(20);
    expect(defaults.MAYO_PLUGIN_STORAGE_MAX_MB).toBe(10);
    expect(defaults.MAYO_PLUGIN_FILES_MAX_MB).toBe(100);
    expect(defaults.DATABASE_LOG_SLOW_MS).toBe(0);
    // Out-of-range values now fail validation instead of silently meaning the default.
    expect(EnvSchema.safeParse({ MAYO_MAX_ACTIVE_PLUGINS: '0' }).success).toBe(false);
    expect(EnvSchema.safeParse({ MAYO_PLUGIN_STORAGE_MAX_MB: 'junk' }).success).toBe(false);
    expect(EnvSchema.safeParse({ DATABASE_LOG_SLOW_MS: '-1' }).success).toBe(false);
    expect(EnvSchema.safeParse({ DATABASE_LOG_SLOW_MS: '3600001' }).success).toBe(false);
  });

  it('explicit-environment plugin limits keep the old fallback behaviour', () => {
    expect(maxActivePlugins({})).toBe(20);
    expect(maxActivePlugins({ MAYO_MAX_ACTIVE_PLUGINS: '5' })).toBe(5);
    expect(pluginStorageMaxBytes({ MAYO_PLUGIN_STORAGE_MAX_MB: '2' })).toBe(2 * 1024 * 1024);
    expect(pluginFilesMaxBytes({})).toBe(100 * 1024 * 1024);
  });

  it('slow-query wrapping follows a live threshold, including turning on later', async () => {
    let limit = 0;
    const lines: Array<{ ms: number; shape: string }> = [];
    const pool = { query: async (sql: string) => { await new Promise((r) => setTimeout(r, 15)); return sql; } };
    instrumentSlowQueries(pool, () => limit, (e) => lines.push(e));
    await pool.query("SELECT * FROM posts WHERE title = 'secret title'");
    expect(lines).toHaveLength(0); // off at wrap time, still off
    limit = 5;
    await pool.query("SELECT * FROM posts WHERE title = 'secret title'");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.shape).toBe('SELECT * FROM posts WHERE title = ?');
    limit = 60_000;
    await pool.query('SELECT 1');
    expect(lines).toHaveLength(1);
  });

  it('doctor warns on a log-flooding slow-query threshold and a huge plugin limit', () => {
    const check = (env: Record<string, string>, name: string) =>
      getSecurityChecks('/nonexistent', { NODE_ENV: 'production', ...env }, 'linux').find((c) => c.name === name);
    expect(check({ DATABASE_LOG_SLOW_MS: '1' }, 'slow query log')?.status).toBe('warn');
    expect(check({ DATABASE_LOG_SLOW_MS: 'junk' }, 'slow query log')?.status).toBe('warn');
    expect(check({ DATABASE_LOG_SLOW_MS: '250' }, 'slow query log')?.status).toBe('ok');
    expect(check({}, 'slow query log')?.status).toBe('ok');
    expect(check({ MAYO_MAX_ACTIVE_PLUGINS: '500' }, 'plugin limit')?.status).toBe('warn');
    expect(check({ MAYO_MAX_ACTIVE_PLUGINS: 'junk' }, 'plugin limit')?.status).toBe('warn');
    expect(check({ MAYO_MAX_ACTIVE_PLUGINS: '20' }, 'plugin limit')?.status).toBe('ok');
    expect(check({}, 'plugin limit')?.status).toBe('ok');
  });
});
