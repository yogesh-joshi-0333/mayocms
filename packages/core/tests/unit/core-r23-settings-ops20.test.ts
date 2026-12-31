import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSecurityChecks } from '../../src/server/services/system/diagnostics.js';
import { renderMetrics, MIN_METRICS_TOKEN_LENGTH } from '../../src/server/services/system/metrics.js';

const dir = mkdtempSync(join(tmpdir(), 'mayo-ops20-'));
const check = (env: Record<string, string>, name: string) =>
  getSecurityChecks(dir, { NODE_ENV: 'production', ...env }, 'linux').find((c) => c.name === name);

describe('settings/ops20: doctor names environment switches Mayo would otherwise ignore', () => {
  it('warns when the metrics or scheduled-jobs secret is set but too short to turn its endpoint on', () => {
    expect(MIN_METRICS_TOKEN_LENGTH).toBe(16);
    const short = check({ METRICS_TOKEN: 'short-token', CRON_SECRET: 'short-secret' }, 'metrics endpoint');
    expect(short?.status).toBe('warn');
    expect(short?.detail).toContain('METRICS_TOKEN');
    expect(short?.detail).toContain('16');
    expect(short?.detail).not.toContain('short-token');
    const cron = check({ METRICS_TOKEN: 'short-token', CRON_SECRET: 'short-secret' }, 'scheduled-jobs endpoint');
    expect(cron?.status).toBe('warn');
    expect(cron?.detail).toContain('CRON_SECRET');
    expect(cron?.detail).not.toContain('short-secret');

    expect(check({}, 'metrics endpoint')?.status).toBe('ok');
    expect(check({}, 'scheduled-jobs endpoint')?.status).toBe('ok');
    const on = { METRICS_TOKEN: 'm'.repeat(16), CRON_SECRET: 'c'.repeat(16) };
    expect(check(on, 'metrics endpoint')?.status).toBe('ok');
    expect(check(on, 'scheduled-jobs endpoint')?.status).toBe('ok');
  });

  it('warns on package-store values Mayo ignores, so added themes and plugins are not silently lost', () => {
    const store = check({ MAYO_PACKAGES_STORE: 'DB' }, 'added packages store');
    expect(store?.status).toBe('warn');
    expect(store?.detail).toContain('MAYO_PACKAGES_STORE=db');
    expect(check({ MAYO_PACKAGES_STORE: 'db' }, 'added packages store')?.status).toBe('ok');
    expect(check({}, 'added packages store')?.status).toBe('ok');

    const readonly = check({ MAYO_PACKAGES_READONLY: 'true' }, 'added packages read-only');
    expect(readonly?.status).toBe('warn');
    expect(readonly?.detail).toContain('MAYO_PACKAGES_READONLY=1');
    expect(check({ MAYO_PACKAGES_READONLY: '1' }, 'added packages read-only')?.status).toBe('ok');
    expect(check({ MAYO_PACKAGES_READONLY: '0' }, 'added packages read-only')?.status).toBe('ok');
  });

  it('warns on experimental-database and supervisor values Mayo ignores', () => {
    const pg = check({ MAYO_EXPERIMENTAL_POSTGRES: 'true' }, 'experimental PostgreSQL');
    expect(pg?.status).toBe('warn');
    expect(pg?.detail).toContain('MAYO_EXPERIMENTAL_POSTGRES=1');
    expect(check({ MAYO_EXPERIMENTAL_POSTGRES: '1' }, 'experimental PostgreSQL')?.status).toBe('ok');
    expect(check({ MAYO_EXPERIMENTAL_MYSQL: 'yes' }, 'experimental MySQL')?.status).toBe('warn');
    expect(check({ MAYO_EXPERIMENTAL_MYSQL: '0' }, 'experimental MySQL')?.status).toBe('ok');

    const supervisor = check({ MAYO_SUPERVISOR: 'OFF' }, 'update supervisor');
    expect(supervisor?.status).toBe('warn');
    expect(supervisor?.detail).toContain('MAYO_SUPERVISOR=off');
    expect(check({ MAYO_SUPERVISOR: 'off' }, 'update supervisor')?.status).toBe('ok');
    expect(check({}, 'update supervisor')?.status).toBe('ok');
  });

  it('warns when a custom update address cannot be trusted or reached safely', () => {
    expect(check({}, 'update address')?.status).toBe('ok');
    const noKeys = check({ MAYO_UPDATE_URL: 'https://mirror.example/latest.json' }, 'update address');
    expect(noKeys?.status).toBe('warn');
    expect(noKeys?.detail).toContain('MAYO_MARKETPLACE_KEYS');
    expect(
      check(
        { MAYO_UPDATE_URL: 'https://mirror.example/latest.json', MAYO_MARKETPLACE_KEYS: 'key1:AAAA' },
        'update address'
      )?.status
    ).toBe('ok');
    const plainHttp = check(
      { MAYO_UPDATE_URL: 'http://mirror.example/latest.json', MAYO_MARKETPLACE_KEYS: 'key1:AAAA' },
      'update address'
    );
    expect(plainHttp?.status).toBe('warn');
    expect(plainHttp?.detail).toContain('https');
    expect(check({ MAYO_UPDATE_URL: 'not an address' }, 'update address')?.status).toBe('warn');
    // A local mirror over http is fine outside production (tests and development).
    expect(
      getSecurityChecks(
        dir,
        { NODE_ENV: 'development', MAYO_UPDATE_URL: 'http://127.0.0.1:9000/latest.json', MAYO_MARKETPLACE_KEYS: 'key1:AAAA' },
        'linux'
      ).find((c) => c.name === 'update address')?.status
    ).toBe('ok');
  });

  it('reports the endpoint and package switches as metrics gauges, without secrets', async () => {
    const brokenDb = {} as never;
    const on = await renderMetrics(brokenDb, '0.1.0', Date.now(), {
      CRON_SECRET: 'c'.repeat(16),
      MAYO_PACKAGES_STORE: 'db',
      MAYO_PACKAGES_READONLY: '1',
      MAYO_SUPERVISED: '1',
      MAYO_SHARED_STATE: 'db',
    });
    expect(on).toContain('mayo_cron_endpoint_enabled 1');
    expect(on).toContain('mayo_packages_in_database 1');
    expect(on).toContain('mayo_packages_readonly 1');
    expect(on).toContain('mayo_supervised 1');
    expect(on).toContain('mayo_shared_state_database 1');
    expect(on).not.toContain('c'.repeat(16));

    const off = await renderMetrics(brokenDb, '0.1.0', Date.now(), { CRON_SECRET: 'short' });
    expect(off).toContain('mayo_cron_endpoint_enabled 0');
    expect(off).toContain('mayo_packages_in_database 0');
    expect(off).toContain('mayo_packages_readonly 0');
    expect(off).toContain('mayo_supervised 0');
    expect(off).toContain('mayo_shared_state_database 0');
    rmSync(dir, { recursive: true, force: true });
  });
});
