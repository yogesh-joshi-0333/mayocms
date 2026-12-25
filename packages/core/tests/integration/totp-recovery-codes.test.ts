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
import { MAX_FAILED_CODES, base32Decode, clearTotpFailures, currentStep, hotp, recordFailedTotpCode } from '../../src/server/services/auth/totp-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

const codeAt = (secret: string, stepOffset = 0) => hotp(base32Decode(secret), currentStep() + stepOffset);

describe('AUTH-MFA-001: TOTP recovery codes', () => {
  let tempBaseDir: string;
  let dbPath: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let secret = '';
  let codes: string[] = [];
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-2fa-rc-'));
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

  const recoveryOf = (r: { data?: Record<string, unknown> }) => r.data?.recoveryCodes as string[];

  it('enable returns 10 distinct recovery codes once; status shows the remaining count', async () => {
    secret = String((await json(await post('/api/v1/auth/totp/setup', { password: 'SuperSecret123!' }))).data?.secret);
    const en = await json(await post('/api/v1/auth/totp/enable', { code: codeAt(secret) }));
    codes = recoveryOf(en);
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    const st = await json(await fetch(`${baseUrl}/api/v1/auth/totp`, { headers: { Cookie: cookie } }));
    expect(st.data?.recoveryCodesRemaining).toBe(10);
    expect(JSON.stringify(st)).not.toContain(codes[0]!);
  });

  it('a recovery code signs in once, then is burned', async () => {
    const t1 = String((await json(await login())).data?.mfaTicket);
    const ok = await post('/api/v1/auth/login/totp', { mfaTicket: t1, code: codes[0]!.toUpperCase() }, '');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toContain('mayo_session=');
    const t2 = String((await json(await login())).data?.mfaTicket);
    const reuse = await post('/api/v1/auth/login/totp', { mfaTicket: t2, code: codes[0]! }, '');
    expect(reuse.status).toBe(401);
    expect((await json(reuse)).error?.code).toBe('INVALID_TOTP_CODE');
    const st = await json(await fetch(`${baseUrl}/api/v1/auth/totp`, { headers: { Cookie: cookie } }));
    expect(st.data?.recoveryCodesRemaining).toBe(9);
  });

  it('regenerating needs the password and invalidates the old set', async () => {
    expect((await post('/api/v1/auth/totp/recovery-codes', { password: 'nope' })).status).toBe(401);
    const fresh = recoveryOf(await json(await post('/api/v1/auth/totp/recovery-codes', { password: 'SuperSecret123!' })));
    expect(fresh).toHaveLength(10);
    const t = String((await json(await login())).data?.mfaTicket);
    const old = await post('/api/v1/auth/login/totp', { mfaTicket: t, code: codes[1]! }, '');
    expect(old.status).toBe(401);
    const good = await post('/api/v1/auth/login/totp', { mfaTicket: t, code: fresh[0]! }, '');
    expect(good.status).toBe(200);
  });
});
