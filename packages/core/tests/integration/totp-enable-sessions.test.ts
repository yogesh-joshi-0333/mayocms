import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';

const codeAt = (secret: string) => hotp(base32Decode(secret), currentStep());

describe('turning on two-factor sign-in ends the other sessions (F4)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };
  const post = (path: string, body: unknown, c = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(c ? { Cookie: c } : {}) },
      body: JSON.stringify(body),
    });
  const login = async () =>
    ((await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '')).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const me = (c: string) => fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: c } });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-2fa-sessions-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post(
      '/api/v1/setup/install',
      {
        siteTitle: 'S',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      },
      ''
    );
    expect(install.status).toBe(200);
    cookie = await login();
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.secret === undefined) delete process.env.MAYO_SECRET_KEY;
    else process.env.MAYO_SECRET_KEY = prev.secret;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps the current session, drops a session opened before 2FA was on', async () => {
    const stolen = await login();
    expect(stolen).not.toBe(cookie);
    expect((await me(stolen)).status).toBe(200);

    const setup = (await (await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' })).json()) as { data: { secret: string } };
    // A wrong code changes nothing.
    expect((await post('/api/v1/auth/totp/enable', { code: '000000' })).status).toBe(400);
    expect((await me(stolen)).status).toBe(200);

    expect((await post('/api/v1/auth/totp/enable', { code: codeAt(setup.data.secret) })).status).toBe(200);
    expect((await me(cookie)).status).toBe(200);
    expect((await me(stolen)).status).toBe(401);
  });
});
