import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { getEnvConfig, loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { getPasskeyUserVerification } from '../../src/server/services/auth/passkey-service.js';
import { enabledCurrencies } from '../../src/server/services/payments/payment-service.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 19 settings/ops16: checkout currencies and passkey user
// verification as server settings, plus database-latency and
// constrained-memory metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'PAYMENTS_CURRENCIES', 'PASSKEY_USER_VERIFICATION'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r19 settings/ops16 (integration)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const api = async (path: string, cookie: string | null, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: never } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, data: json.data as never };
  };
  const field = (groups: Group[], key: string) => groups.flatMap((g) => g.fields).find((f) => f.key === key)!;
  const savePayments = (values: Record<string, unknown>, cookie: string | null = owner) =>
    api('/settings/server/payments', cookie, 'PUT', { values });
  const saveSecurity = async (patch: Record<string, unknown>) => {
    const listed = await api('/settings/server', owner);
    const security = (listed.data as unknown as Group[]).find((g) => g.id === 'security')!;
    const values = Object.fromEntries(security.fields.map((f) => [f.key, f.value]));
    return api('/settings/server/security', owner, 'PUT', { values: { ...values, ...patch } });
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r19-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    for (const k of ['PAYMENTS_CURRENCIES', 'PASSKEY_USER_VERIFICATION']) delete process.env[k];
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops16', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  }, 60_000);

  afterAll(async () => {
    await savePayments({ PAYMENTS_CURRENCIES: 'usd,eur,gbp,inr,aud,cad,sgd,jpy' }).catch(() => undefined);
    await saveSecurity({ PASSKEY_USER_VERIFICATION: 'required' }).catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('currencies show the default, save, reach checkouts and export', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await savePayments({ PAYMENTS_CURRENCIES: 'usd' }, null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    expect(field(listed.data as unknown as Group[], 'PAYMENTS_CURRENCIES')).toMatchObject({ value: 'usd,eur,gbp,inr,aud,cad,sgd,jpy', locked: false });
    expect(field(listed.data as unknown as Group[], 'PASSKEY_USER_VERIFICATION')).toMatchObject({ value: 'required', locked: false });

    const saved = await savePayments({ PAYMENTS_CURRENCIES: 'inr,usd' });
    expect(saved.status).toBe(200);
    expect(getEnvConfig().PAYMENTS_CURRENCIES).toBe('inr,usd');
    expect(enabledCurrencies()).toEqual(['inr', 'usd']);

    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect((exported.data as unknown as { server: Record<string, string> }).server.PAYMENTS_CURRENCIES).toBe('inr,usd');
  });

  it('bad currency lists are refused, nothing changes', async () => {
    expect((await savePayments({ PAYMENTS_CURRENCIES: 'us' })).status).toBe(422);
    expect((await savePayments({ PAYMENTS_CURRENCIES: 'usd,usd' })).status).toBe(422);
    expect((await savePayments({ PAYMENTS_CURRENCIES: 'usd;eur' })).status).toBe(422);
    expect(getEnvConfig().PAYMENTS_CURRENCIES).toBe('inr,usd');
  });

  it('passkey verification saves and applies without a restart', async () => {
    expect(getPasskeyUserVerification()).toBe('required');
    const saved = await saveSecurity({ PASSKEY_USER_VERIFICATION: 'preferred' });
    expect(saved.status).toBe(200);
    expect(field(saved.data as unknown as Group[], 'PASSKEY_USER_VERIFICATION').value).toBe('preferred');
    expect(getPasskeyUserVerification()).toBe('preferred');
    expect((await saveSecurity({ PASSKEY_USER_VERIFICATION: 'sometimes' })).status).toBe(422);
    expect(getPasskeyUserVerification()).toBe('preferred');
    expect((await saveSecurity({ PASSKEY_USER_VERIFICATION: 'required' })).status).toBe(200);
  });

  it('metrics carry database latency and constrained memory', async () => {
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toMatch(/^mayo_database_query_seconds \d+(\.\d+)?$/m);
    expect(text).toMatch(/^mayo_process_constrained_memory_bytes \d+$/m);
    expect(text).toContain('mayo_database_up 1');
  });
});
