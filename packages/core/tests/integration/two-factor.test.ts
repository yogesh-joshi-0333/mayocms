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
import { MAX_FAILED_CODES, base32Decode, clearTotpFailures, currentStep, hotp, recordFailedTotpCode } from '../../src/server/services/auth/totp-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';
import { rawQuery } from '../helpers/dialect.js';

const codeAt = (secret: string, stepOffset = 0) => hotp(base32Decode(secret), currentStep() + stepOffset);

describe('C19: two-factor login (TOTP)', () => {
  let tempBaseDir: string;
  let dbPath: string;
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
  const json = async (r: Response) => (await r.json()) as { success: boolean; data?: Record<string, unknown>; error?: { code: string } };
  const login = () => post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, '');

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-2fa-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post(
      '/api/v1/setup/install',
      {
        siteTitle: '2FA Site',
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
    const res = await login();
    cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('enrols only after a valid code proves the authenticator works', async () => {
    const setup = await json(await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' }));
    secret = String(setup.data?.secret);
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(String(setup.data?.otpauthUrl)).toContain(`secret=${secret}`);

    // Still off until confirmed: password login gives a session directly.
    expect((await json(await login())).data?.mfaRequired).toBeUndefined();

    const bad = await post('/api/v1/auth/totp/enable', { code: '000000' });
    expect(bad.status).toBe(400);
    const good = await post('/api/v1/auth/totp/enable', { code: codeAt(secret) });
    expect(good.status).toBe(200);
    expect((await json(await fetch(`${baseUrl}/api/v1/auth/totp`, { headers: { Cookie: cookie } }))).data?.enabled).toBe(true);
  });

  it('keeps the authenticator secret encrypted, with a key the installer wrote to .env', async () => {
    const stored = (await rawQuery('SELECT secret FROM user_totp'))[0] as { secret: string };
    expect(stored.secret).toMatch(/^v1:/);
    expect(stored.secret).not.toContain(secret);
    expect(readFileSync(join(tempBaseDir, '.env'), 'utf8')).toMatch(/^MAYO_SECRET_KEY=[0-9a-f]{64}$/m);
  });

  it('password login now needs a code; no session cookie before it', async () => {
    const step1 = await login();
    expect(step1.headers.get('set-cookie')).toBeNull();
    const body = await json(step1);
    expect(body.data?.mfaRequired).toBe(true);
    const ticket = String(body.data?.mfaTicket);

    const wrong = await post('/api/v1/auth/login/totp', { mfaTicket: ticket, code: '123456' }, '');
    expect(wrong.status).toBe(401);
    expect((await json(wrong)).error?.code).toBe('INVALID_TOTP_CODE');

    // The enrolment code's step was consumed; use the next step (still within drift).
    const used = codeAt(secret, 1);
    const okRes = await post('/api/v1/auth/login/totp', { mfaTicket: ticket, code: used }, '');
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('set-cookie')).toContain('mayo_session=');

    // Ticket is single-use, and the same code can't be replayed.
    const again = await post('/api/v1/auth/login/totp', { mfaTicket: ticket, code: used }, '');
    expect((await json(again)).error?.code).toBe('MFA_TICKET_INVALID');
    const t2 = String((await json(await login())).data?.mfaTicket);
    const replay = await post('/api/v1/auth/login/totp', { mfaTicket: t2, code: used }, '');
    expect((await json(replay)).error?.code).toBe('INVALID_TOTP_CODE');
  });

  it('burns the ticket after 5 wrong codes', async () => {
    const ticket = String((await json(await login())).data?.mfaTicket);
    let last = '';
    for (let i = 0; i < 5; i++) {
      last = String((await json(await post('/api/v1/auth/login/totp', { mfaTicket: ticket, code: '000000' }, ''))).error?.code);
    }
    expect(last).toBe('MFA_TICKET_INVALID');
  });

  it('disabling needs the current password; the CLI can reset a lost phone', async () => {
    const refused = await post('/api/v1/auth/totp/disable', { password: 'wrong-password' });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toBe('That password is not correct.');
    expect((await post('/api/v1/auth/totp/disable', { password: 'SuperSecret123!' })).status).toBe(200);
    expect((await json(await login())).data?.mfaRequired).toBeUndefined();

    // Re-enable, then recover via CLI.
    const s = String((await json(await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' }))).data?.secret);
    expect((await post('/api/v1/auth/totp/enable', { code: codeAt(s) })).status).toBe(200);
    expect((await json(await login())).data?.mfaRequired).toBe(true);
    expect(await runCli(['user:reset-2fa', 'admin'], { baseDir: tempBaseDir, dbPath })).toContain('turned off');
    // The reset signs the user out everywhere, so this suite's session is gone too: sign in again.
    expect((await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } })).status).toBe(401);
    const fresh = await login();
    expect((await json(fresh)).data?.mfaRequired).toBeUndefined();
    cookie = (fresh.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  it('a known password cannot mint unlimited code tickets (login limit is only reset after the code)', async () => {
    const s2 = String((await json(await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' }))).data?.secret);
    expect((await post('/api/v1/auth/totp/enable', { code: codeAt(s2) })).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await login()).status);
    expect(statuses.slice(0, 3).every((st) => st === 200)).toBe(true);
    expect(statuses).toContain(429);
    // Once refused, it stays refused (no fresh tickets).
    expect(statuses.slice(statuses.indexOf(429)).every((st) => st === 429)).toBe(true);
  });
  it('after too many wrong codes across tickets, two-factor sign-in is paused (F1)', async () => {
    const me = await json(await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } }));
    const userId = String((me.data as { user: { id: string } }).user.id);
    resetLoginRateLimits();
    for (let i = 0; i < MAX_FAILED_CODES; i++) await recordFailedTotpCode(userId);
    const locked = await login();
    expect(locked.status).toBe(429);
    expect((await json(locked)).error?.code).toBe('MFA_LOCKED');
    await clearTotpFailures(userId);
    resetLoginRateLimits();
  });
});

