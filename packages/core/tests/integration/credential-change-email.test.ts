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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';

const codeAt = (secret: string) => hotp(base32Decode(secret), currentStep());

describe('the account owner is emailed when a sign-in credential changes (F4/F14)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let password = 'SuperSecret123!';
  const mails: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };
  const send = (method: string, path: string, body?: unknown, c = cookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(c ? { Cookie: c } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** Notices go out in the background, after the answer: wait for the next one. */
  const nextMail = async (from: number) => {
    for (let i = 0; i < 100 && mails.length <= from; i++) await new Promise((r) => setTimeout(r, 20));
    return mails[from];
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-cred-mail-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    delete process.env.MAYO_SECRET_KEY;
    resetRateLimiters();
    setMailTransport(async (m) => {
      mails.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Notice Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: password,
        databaseType: 'sqlite',
        branding: { brandName: 'Notice Brand', primaryColor: '#3b82f6' },
      },
      ''
    );
    expect(install.status).toBe(200);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password }, '');
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await new Promise((r) => setTimeout(r, 100));
    mails.length = 0; // ignore any setup mail
  });

  afterAll(() => {
    setMailTransport(null);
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

  it('a new application password', async () => {
    const n = mails.length;
    expect((await send('POST', '/api/v1/auth/app-passwords', { name: 'cli-tool', password })).status).toBe(201);
    const mail = await nextMail(n);
    expect(mail?.to).toBe('admin@example.com');
    // System email signs with the white-label brand first, then the site title.
    expect(mail?.subject).toContain('Notice Brand');
    expect(mail?.text).toContain('application password');
    expect(mail?.text).toContain('cli-tool');
  });

  it('turning two-factor sign-in on and off', async () => {
    const setup = (await (await send('POST', '/api/v1/auth/totp/setup', { password })).json()) as { data: { secret: string } };
    let n = mails.length;
    expect((await send('POST', '/api/v1/auth/totp/enable', { code: codeAt(setup.data.secret) })).status).toBe(200);
    expect((await nextMail(n))?.text).toContain('turned on');
    n = mails.length;
    expect((await send('POST', '/api/v1/auth/totp/disable', { password })).status).toBe(200);
    expect((await nextMail(n))?.text).toContain('turned off');
  });

  it('changing the password, but not a failed attempt', async () => {
    const n = mails.length;
    expect((await send('PATCH', '/api/v1/auth/profile', { currentPassword: 'wrong-one', newPassword: 'EvenMoreSecret456!' })).status).toBe(403);
    expect((await send('PATCH', '/api/v1/auth/profile', { currentPassword: password, newPassword: 'EvenMoreSecret456!' })).status).toBe(200);
    password = 'EvenMoreSecret456!';
    const mail = await nextMail(n);
    expect(mail?.to).toBe('admin@example.com');
    expect(mail?.text).toContain('password was changed');
    await new Promise((r) => setTimeout(r, 100));
    expect(mails.length).toBe(n + 1);
  });

  it('a correct password with wrong two-factor codes: one notice on the third wrong code, none for a single typo (F1)', async () => {
    const setup = (await (await send('POST', '/api/v1/auth/totp/setup', { password })).json()) as { data: { secret: string } };
    expect((await send('POST', '/api/v1/auth/totp/enable', { code: codeAt(setup.data.secret) })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 100));
    const key = base32Decode(setup.data.secret);
    const valid = [-1, 0, 1].map((d) => hotp(key, currentStep() + d));
    const wrong = ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
    const login = (await (await send('POST', '/api/v1/auth/login', { email: 'admin', password }, '')).json()) as {
      data: { mfaTicket: string };
    };
    const n = mails.length;
    const wrongCode = async () =>
      expect((await send('POST', '/api/v1/auth/login/totp', { mfaTicket: login.data.mfaTicket, code: wrong }, '')).status).toBe(401);
    await wrongCode();
    await wrongCode(); // a typo or two by the owner is not worth an email
    await new Promise((r) => setTimeout(r, 150));
    expect(mails.length).toBe(n);
    await wrongCode();
    const mail = await nextMail(n);
    expect(mail?.to).toBe('admin@example.com');
    expect(mail?.text).toContain('wrong two-factor code');
    await new Promise((r) => setTimeout(r, 150));
    expect(mails.length).toBe(n + 1);
  });
});
