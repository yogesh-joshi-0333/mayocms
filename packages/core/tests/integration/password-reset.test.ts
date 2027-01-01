import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { confirmPasswordReset, requestEmailChange, requestPasswordReset, verifyEmailToken } from '../../src/server/services/auth/password-reset.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { eq } from 'drizzle-orm';
import { applicationPasswords, users } from '../../src/server/db/schema.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';

const cookieOf = (h: string | null) => (h ?? '').split(';')[0] ?? '';

describe('C15: password reset by email', () => {
  let tempBaseDir: string;
  let dbPath: string;
  let server: Server;
  let baseUrl: string;
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, body: unknown, cookie?: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  const login = (password: string) => post('/api/v1/auth/login', { email: 'admin', password });
  /** The reset mail is sent after the answer, so wait for it. */
  const mailArrived = async (count: number) => {
    for (let i = 0; i < 150 && outbox.length < count; i++) await new Promise((r) => setTimeout(r, 20));
  };
  const tokenFrom = (mail: MailMessage) => decodeURIComponent(/token=([^\s]+)/.exec(mail.text)?.[1] ?? '');

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-reset-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetRateLimiters();
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Reset Site',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(install.status).toBe(200);
  });

  afterAll(() => {
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('wp_logout gives plugins the user id, never the session token', async () => {
    const seen: unknown[] = [];
    pluginEngine.hooks.on('wp_logout', (payload) => void seen.push(payload), 10, 'test-observer');
    try {
      const res = await login('SuperSecret123!');
      const cookie = cookieOf(res.headers.get('set-cookie'));
      const token = cookie.split('=')[1] ?? '';
      await post('/api/v1/auth/logout', {}, cookie);
      await new Promise((r) => setTimeout(r, 20));
      expect(seen).toHaveLength(1);
      expect(JSON.stringify(seen[0])).not.toContain(token);
      expect((seen[0] as { userId: string | null }).userId).toBeTruthy();
    } finally {
      pluginEngine.removeAllForPlugin('test-observer');
    }
  });

  it('does not reveal whether an account exists', async () => {
    const unknown = await post('/api/v1/auth/password-reset/request', { identifier: 'nobody@example.com' });
    const known = await post('/api/v1/auth/password-reset/request', { identifier: 'admin@example.com' });
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    expect(await unknown.json()).toMatchObject({ success: true });
    await mailArrived(1);
    expect(outbox.filter((m) => m.to === 'nobody@example.com')).toHaveLength(0);
    expect(outbox.at(-1)?.to).toBe('admin@example.com');
    expect(outbox.at(-1)?.text).toContain('/admin/reset-password?token=');
  });

  it('says so when the site cannot send email, the same for every account (G6)', async () => {
    setMailTransport(null); // no transport and no SMTP_HOST in the test environment
    try {
      const outboxBefore = outbox.length;
      const known = (await (await post('/api/v1/auth/password-reset/request', { identifier: 'admin@example.com' })).json()) as { data: { message: string } };
      const unknown = (await (await post('/api/v1/auth/password-reset/request', { identifier: 'nobody@example.com' })).json()) as { data: { message: string } };
      expect(known.data.message).toMatch(/cannot send email/i);
      expect(known.data.message).toMatch(/mayo user:reset-password/);
      expect(unknown.data.message).toBe(known.data.message); // nothing about which accounts exist
      expect(outbox.length).toBe(outboxBefore);
    } finally {
      setMailTransport(async (m) => {
        outbox.push(m);
        return { sent: true };
      });
    }
  });

  it('answers as fast for a real account as for an unknown one (the mail is sent after the answer)', async () => {
    // A slow mail server must not show through: only real accounts send mail, so waiting for it would reveal them.
    setMailTransport(async (m) => {
      await new Promise((r) => setTimeout(r, 600));
      outbox.push(m);
      return { sent: true };
    });
    try {
      const time = async (identifier: string) => {
        const t0 = Date.now();
        const res = await post('/api/v1/auth/password-reset/request', { identifier });
        expect(res.status).toBe(200);
        return Date.now() - t0;
      };
      const unknown = await time('nobody-here@example.com');
      const known = await time('admin@example.com');
      expect(known, `known ${known} ms, unknown ${unknown} ms`).toBeLessThan(400);
    } finally {
      setMailTransport(async (m) => {
        outbox.push(m);
        return { sent: true };
      });
    }
  });

  it('changes the password, revokes sessions, and the link works only once', async () => {
    const before = await login('SuperSecret123!');
    expect(before.status).toBe(200);
    const oldCookie = cookieOf(before.headers.get('set-cookie'));

    outbox.length = 0;
    await post('/api/v1/auth/password-reset/request', { identifier: 'admin' });
    await mailArrived(1);
    const token = tokenFrom(outbox[0]!);
    expect(token.length).toBeGreaterThan(20);

    const cut = await post('/api/v1/auth/password-reset/confirm', { token: token.slice(0, 8), newPassword: 'BrandNew456!' });
    expect(((await cut.json()) as { error: { message: string } }).error.message).toMatch(/link is not complete/);

    const weak = await post('/api/v1/auth/password-reset/confirm', { token, newPassword: 'short' });
    expect(weak.status).toBe(400);
    expect(((await weak.json()) as { error: unknown }).error).toMatchObject({ code: 'WEAK_PASSWORD', message: 'The password must be at least 8 characters.' });

    const ok = await post('/api/v1/auth/password-reset/confirm', { token, newPassword: 'BrandNew456!' });
    // Only an invited person is signed in by the link; a reset asks for the new password.
    expect(ok.headers.get('set-cookie')).toBeNull();
    expect(ok.status).toBe(200);

    // Old session revoked, old password rejected, new password works.
    const me = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: oldCookie } });
    expect(me.status).toBe(401);
    expect((await login('SuperSecret123!')).status).toBe(401);
    expect((await login('BrandNew456!')).status).toBe(200);

    const reuse = await post('/api/v1/auth/password-reset/confirm', { token, newPassword: 'Another789!' });
    expect(reuse.status).toBe(400);
    expect(((await reuse.json()) as { error: { code: string } }).error.code).toBe('INVALID_RESET_TOKEN');
  });

  it('expires tokens after 1 hour and keeps only the newest link', async () => {
    const { db } = getDatabase(dbPath);
    outbox.length = 0;
    await requestPasswordReset(db, 'admin', { siteUrl: baseUrl });
    const first = tokenFrom(outbox[0]!);
    await requestPasswordReset(db, 'admin', { siteUrl: baseUrl });
    const second = tokenFrom(outbox[1]!);

    await expect(confirmPasswordReset(db, first, 'Valid1234!')).rejects.toMatchObject({ code: 'INVALID_RESET_TOKEN' });
    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await expect(confirmPasswordReset(db, second, 'Valid1234!', later)).rejects.toMatchObject({
      code: 'INVALID_RESET_TOKEN',
    });
  });

  it('B18: finds an account whose username has capital letters', async () => {
    const { db } = getDatabase(dbPath);
    await execRun(db.update(users).set({ username: 'AdminUser' }).where(eq(users.username, 'admin')));
    try {
      outbox.length = 0;
      const res = await requestPasswordReset(db, 'AdminUser', { siteUrl: baseUrl });
      expect(res.emailed).toBe(true);
      expect(outbox[0]?.to).toBe('admin@example.com');
    } finally {
      await execRun(db.update(users).set({ username: 'admin' }).where(eq(users.username, 'AdminUser')));
    }
  });

  it('a reset also ends the application passwords and the answer says so', async () => {
    const { db } = getDatabase(dbPath);
    const { createApplicationPassword } = await import('../../src/server/services/auth/app-passwords.js');
    const admin = (await execAll(db.select({ id: users.id }).from(users)))[0]!;
    await createApplicationPassword(db, admin.id, 'phone');
    outbox.length = 0;
    await requestPasswordReset(db, 'admin', { siteUrl: baseUrl });
    const res = await post('/api/v1/auth/password-reset/confirm', { token: tokenFrom(outbox[0]!), newPassword: 'Fresh12345!' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { message: string } };
    expect(body.data.message).toMatch(/application passwords/i);
    expect(body.data.message).toMatch(/passkeys/i);
    const left = await execAll(db.select().from(applicationPasswords).where(eq(applicationPasswords.userId, admin.id)));
    expect(left).toHaveLength(0);
  });

  it('two parallel confirms with one link: exactly one wins and only its password works', async () => {
    const { db } = getDatabase(dbPath);
    outbox.length = 0;
    await requestPasswordReset(db, 'admin', { siteUrl: baseUrl });
    const token = tokenFrom(outbox[0]!);
    const results = await Promise.allSettled([
      confirmPasswordReset(db, token, 'RaceAlpha123!'),
      confirmPasswordReset(db, token, 'RaceBravo123!'),
    ]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0]!.reason as { code?: string }).code).toBe('INVALID_RESET_TOKEN');
    const winner = results[0]!.status === 'fulfilled' ? 'RaceAlpha123!' : 'RaceBravo123!';
    const loser = winner === 'RaceAlpha123!' ? 'RaceBravo123!' : 'RaceAlpha123!';
    resetRateLimiters();
    expect((await login(winner)).status).toBe(200);
    expect((await login(loser)).status).toBe(401);
  });
  it('two parallel opens of one email-change link: exactly one wins', async () => {
    const { db } = getDatabase(dbPath);
    const admin = (await execAll(db.select().from(users).where(eq(users.username, 'admin'))))[0]!;
    outbox.length = 0;
    await requestEmailChange(db, { id: admin.id, displayName: admin.displayName }, 'race-new@example.com', {
      siteUrl: baseUrl,
      siteName: 'Reset Site',
    });
    const token = tokenFrom(outbox[0]!);
    const results = await Promise.allSettled([verifyEmailToken(db, token), verifyEmailToken(db, token)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0]!.reason as { code?: string }).code).toBe('INVALID_VERIFICATION_TOKEN');
    const after = (await execAll(db.select({ email: users.email }).from(users).where(eq(users.id, admin.id))))[0]!;
    expect(after.email).toBe('race-new@example.com');
    await expect(verifyEmailToken(db, token)).rejects.toMatchObject({ code: 'INVALID_VERIFICATION_TOKEN' });
  });
});
