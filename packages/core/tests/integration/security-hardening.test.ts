import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { updateEnvFile } from '../../src/server/config/env-file.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport } from '../../src/server/services/email/mailer.js';
import { getAssistantSettings, setAssistantSettings } from '../../src/server/services/ai/assistant-config.js';
import { MemorySharedState } from '../../src/server/services/shared/shared-state.js';

describe('security hardening', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'SuperSecret123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-hardening-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Hard', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
    await send('owner', 'POST', '/api/v1/users', { username: 'manager', email: 'manager@h.test', displayName: 'M', password: 'SuperSecret123!', roleId: 'admin' });
    await login('manager');
  });
  afterAll(async () => {
    setMailTransport(null);
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('never sends a stored AI key to a new provider or address', async () => {
    const conn = getDatabase();
    const base = { provider: 'openai', model: 'm' };
    await setAssistantSettings(conn, { ...base, baseUrl: 'https://ai.example/v1', apiKey: 'sk-original-1234' });
    expect((await setAssistantSettings(conn, { ...base, model: 'other', baseUrl: 'https://ai.example/v2' })).hasKey).toBe(true);
    expect((await setAssistantSettings(conn, { ...base, baseUrl: 'https://attacker.example/v1' })).hasKey).toBe(false);
    // Changing it back does not bring the key back either.
    expect((await setAssistantSettings(conn, { ...base, baseUrl: 'https://ai.example/v1' })).hasKey).toBe(false);
    await setAssistantSettings(conn, { ...base, baseUrl: 'https://ai.example/v1', apiKey: 'sk-original-1234' });
    await setAssistantSettings(conn, { ...base, provider: 'anthropic', baseUrl: 'https://ai.example/v1' });
    expect((await getAssistantSettings(conn)).hasKey).toBe(false);
  });

  it('only a super-admin deletes backups, and nobody prunes them by asking for a low limit', async () => {
    const made: string[] = [];
    // Asking for a low retention limit is refused outright now (under 3),
    // so it can never prune older backups away.
    expect((await send('manager', 'POST', '/api/v1/tools/backups', { maxRetained: 1 })).status).toBe(400);
    for (let i = 0; i < 2; i++) {
      const res = await send('manager', 'POST', '/api/v1/tools/backups', {});
      expect(res.status).toBe(201);
      made.push(((await res.json()) as { data: { backup: { fileName: string } } }).data.backup.fileName);
      await new Promise((r) => setTimeout(r, 1100)); // file names carry the second
    }
    const names = async () => ((await (await send('owner', 'GET', '/api/v1/tools/backups')).json()) as { data: { items: Array<{ fileName: string }> } }).data.items.map((i) => i.fileName);
    expect(await names()).toEqual(expect.arrayContaining(made));
    expect((await send('manager', 'DELETE', `/api/v1/tools/backups/${made[0]}`)).status).toBe(403);
    expect(await names()).toContain(made[0]);
    expect((await send('owner', 'DELETE', `/api/v1/tools/backups/${made[0]}`)).status).toBe(200);
  });

  it('only a super-admin changes how many backups are kept through settings', async () => {
    // A lower saved count prunes older backups on the next backup, so the settings route
    // must follow the same rule as POST /tools/backups { maxRetained }.
    expect((await send('manager', 'PATCH', '/api/v1/settings', { backupRetentionCount: 3 })).status).toBe(403);
    const kept = async () => ((await (await send('owner', 'GET', '/api/v1/settings')).json()) as { data: { backupRetentionCount?: number } }).data.backupRetentionCount;
    expect(await kept()).not.toBe(3);
    // Sending the current value unchanged (the full settings form does this) is still fine.
    const current = await kept();
    expect((await send('manager', 'PATCH', '/api/v1/settings', { backupRetentionCount: current })).status).toBe(200);
    expect((await send('owner', 'PATCH', '/api/v1/settings', { backupRetentionCount: 4 })).status).toBe(200);
    expect(await kept()).toBe(4);
    expect((await send('owner', 'PATCH', '/api/v1/settings', { backupRetentionCount: current })).status).toBe(200);
  });

  it('blocks a cross-site sign-in form however the address is spelled', async () => {
    for (const path of ['/api/v1/auth/login', '/API/v1/AUTH/login', '/Api/V1/auth/LOGIN']) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'https://evil.test', 'Sec-Fetch-Site': 'cross-site' },
        body: 'email=owner&password=SuperSecret123!',
      });
      expect(res.status).toBe(403);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('answers a new sign-up without waiting for the mail server', async () => {
    const settings = { siteTitle: 'Hard', brandName: 'Hard', primaryColor: '#2563eb', registrationOpen: true };
    expect((await send('owner', 'PUT', '/api/v1/settings', settings)).status).toBe(200);
    let release = () => {};
    let asked = false;
    setMailTransport(async () => {
      asked = true;
      await new Promise<void>((r) => (release = r));
      return { sent: true };
    });
    // Would hang for ever (and time out) if the answer waited for the mail.
    const res = await send('', 'POST', '/api/v1/auth/register', { username: 'newbie', email: 'newbie@h.test', displayName: 'N', password: 'MemberPass123!' });
    expect(res.status).toBe(201);
    for (let i = 0; i < 100 && !asked; i++) await new Promise((r) => setTimeout(r, 20));
    expect(asked).toBe(true);
    release();
  }, 10_000);

  it('tells anonymous callers only whether the site is healthy', async () => {
    const anonymous = await (await send('', 'GET', '/api/v1/health')).json();
    expect((anonymous as { data: unknown }).data).toEqual({ status: 'healthy' });
    expect(JSON.stringify(anonymous)).not.toContain(process.version);
    expect(((await (await send('owner', 'GET', '/api/v1/health')).json()) as { data: { nodeVersion: string } }).data.nodeVersion).toBe(process.version);
    expect(((await (await send('', 'GET', '/api/v1/setup/health')).json()) as { data: unknown }).data).toEqual({ isInstalled: true, telemetryAvailable: expect.any(Boolean) });
  });

  it('limits the search page like the search API', async () => {
    resetRateLimiters();
    let limited = 0;
    for (let i = 0; i < 80 && !limited; i++) if ((await send('', 'GET', `/api/v1/search?q=w${i}`)).status === 429) limited = i;
    expect(limited).toBeGreaterThan(0);
    expect((await send('', 'GET', '/search?q=another')).status).toBe(429);
    resetRateLimiters();
  });

  it('reads a shared value without removing it', async () => {
    const state = new MemorySharedState();
    await state.put('s', 'k', 'v', 1000, 0);
    expect(await Promise.all([state.peek('s', 'k', 1), state.peek('s', 'k', 1)])).toEqual(['v', 'v']);
    expect(await state.peek('s', 'k', 2000)).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('keeps .env readable by its owner only', () => {
    const file = join(siteDir, '.env');
    writeFileSync(file, 'A=1\n', { mode: 0o644 });
    updateEnvFile(siteDir, { B: '2' });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
