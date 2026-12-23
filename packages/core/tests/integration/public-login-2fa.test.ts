import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';
import { loginStep } from '../../src/client/scripts/login-flow.js';

const codeAt = (secret: string, ahead = 0) => hotp(base32Decode(secret), currentStep() + ahead);

// Scan B1: the public /login page never asked for the code, so people with 2FA could not sign in there.
describe('public /login with two-factor sign-in (scan B1)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let secret = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };
  const post = (path: string, body: unknown, c = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(c ? { Cookie: c } : {}) },
      body: JSON.stringify(body),
    });
  /** What the page's fetch does, plus the session cookie it would get. */
  let lastCookie = '';
  const browserFetch = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    const res = await fetch(`${baseUrl}${url}`, { ...init, headers: { ...init.headers, Origin: baseUrl } });
    const set = res.headers.get('set-cookie');
    if (set) lastCookie = set.split(';')[0] ?? '';
    return res;
  };
  const me = (c: string) => fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: c } });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-public-login-2fa-'));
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
      '',
    );
    expect(install.status).toBe(200);
    cookie = ((await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '')).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const setup = (await (await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' })).json()) as { data: { secret: string } };
    secret = setup.data.secret;
    expect((await post('/api/v1/auth/totp/enable', { code: codeAt(secret) })).status).toBe(200);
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

  it('asks for the code after the password, then signs in with it', async () => {
    lastCookie = '';
    const first = await loginStep(browserFetch, { email: 'admin', password: 'SuperSecret123!', ticket: null, code: '' });
    expect(first.kind).toBe('code-needed');
    expect(lastCookie).toBe(''); // no session from the password alone
    if (first.kind !== 'code-needed') return;

    const wrong = await loginStep(browserFetch, { email: 'admin', password: '', ticket: first.ticket, code: '000000' });
    expect(wrong).toMatchObject({ kind: 'error', restart: false });

    // The current code was used to turn 2FA on (codes are single-use); the next window's code is accepted.
    const second = await loginStep(browserFetch, { email: 'admin', password: '', ticket: first.ticket, code: codeAt(secret, 1) });
    expect(second.kind).toBe('signed-in');
    expect((await me(lastCookie)).status).toBe(200);
  });

  it('an expired or used ticket sends the visitor back to the password step', async () => {
    const again = await loginStep(browserFetch, { email: 'admin', password: '', ticket: 'x'.repeat(40), code: '123456' });
    expect(again).toMatchObject({ kind: 'error', restart: true });
  });

  it('a wrong password is an error, not a sign-in', async () => {
    const res = await loginStep(browserFetch, { email: 'admin', password: 'nope-nope-nope', ticket: null, code: '' });
    expect(res.kind).toBe('error');
  });

  it('the /login page uses these steps and has a code field', () => {
    const page = readFileSync(join(__dirname, '..', '..', 'src', 'client', 'pages', 'login.astro'), 'utf8');
    expect(page).toContain("from '../scripts/login-flow'");
    expect(page).toContain('loginStep(');
    expect(page).toMatch(/autocomplete="one-time-code"/);
  });
});
