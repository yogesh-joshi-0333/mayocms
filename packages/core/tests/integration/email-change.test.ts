import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

const PASSWORD = 'SuperSecret123!';

describe('changing an email address', () => {
  let dir: string;
  let server: Server;
  let base: string;
  let owner = '';
  let writer = '';
  let writerId = '';
  const mails: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const api = async (method: string, path: string, body?: unknown, cookie = '') => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '', body: (await res.json()) as any };
  };
  const signIn = async (email: string) => (await api('POST', '/auth/login', { email, password: PASSWORD })).cookie;
  const emailOf = async (cookie: string) => (await api('GET', '/auth/me', undefined, cookie)).body.data.user.email as string;
  const mailWorks = () => setMailTransport(async (m) => { mails.push(m); return { sent: true }; });
  const tokenIn = (mail: MailMessage) => decodeURIComponent(/token=(\S+)/.exec(mail.text)![1]!);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-email-change-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await api('POST', '/setup/install', { siteTitle: 'Bakery', adminUsername: 'admin', adminEmail: 'owner@example.com', adminPassword: PASSWORD, databaseType: 'sqlite' });
    owner = await signIn('admin');
    const made = await api('POST', '/users', { username: 'writer', email: 'writer@example.com', displayName: 'Writer', password: PASSWORD, roleId: 'author' }, owner);
    writerId = made.body.data.user.id;
    writer = await signIn('writer');
  });
  afterAll(() => {
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('without a mail setup only the owner can change it, with the password', async () => {
    expect((await api('POST', '/auth/email', { email: 'new@example.com', password: PASSWORD }, writer)).body.error.code).toBe('EMAIL_NOT_CONFIGURED');
    expect((await api('POST', '/auth/email', { email: 'boss@example.com', password: 'wrong' }, owner)).status).toBe(403);
    expect((await api('POST', '/auth/email', { email: 'writer@example.com', password: PASSWORD }, owner)).body.error.code).toBe('EMAIL_TAKEN');
    expect((await api('POST', '/auth/email', { email: 'Boss@example.com', password: PASSWORD }, owner)).body.data.changed).toBe(true);
    expect(await emailOf(owner)).toBe('boss@example.com');
  });

  it('with mail the address changes when the link sent to it is opened', async () => {
    mailWorks();
    mails.length = 0;
    const asked = await api('POST', '/auth/email', { email: 'new@example.com', password: PASSWORD }, writer);
    expect(asked.status).toBe(200);
    expect(mails.map((m) => m.to)).toEqual(['new@example.com']);
    expect(await emailOf(writer)).toBe('writer@example.com');

    const token = tokenIn(mails[0]!);
    const forged = `${token.split('.')[0]}.${Buffer.from('thief@example.com').toString('base64url')}`;
    expect((await api('POST', '/auth/verify-email', { token: forged })).status).toBe(400);
    expect((await api('POST', '/auth/verify-email', { token })).body.data.message).toContain('new@example.com');
    expect(await emailOf(writer)).toBe('new@example.com');
    await expect.poll(() => mails.at(-1)?.to).toBe('writer@example.com'); // the old address is told
    expect((await api('POST', '/auth/verify-email', { token })).status).toBe(400);
  });

  it('a taken address gets the same answer and no mail', async () => {
    mails.length = 0;
    const taken = await api('POST', '/auth/email', { email: 'boss@example.com', password: PASSWORD }, writer);
    expect(taken.status).toBe(200);
    expect(taken.body.data.message).toContain('We sent a link to boss@example.com');
    expect(mails).toHaveLength(0);
  });

  it('an administrator corrects the address of someone else, not their own', async () => {
    expect((await api('PATCH', `/users/${writerId}`, { email: 'boss@example.com' }, owner)).status).toBe(409);
    expect((await api('PATCH', `/users/${writerId}`, { email: 'Fixed@example.com' }, owner)).body.data.user.email).toBe('fixed@example.com');
    const me = (await api('GET', '/auth/me', undefined, owner)).body.data.user.id;
    expect((await api('PATCH', `/users/${me}`, { email: 'other@example.com' }, owner)).body.error.code).toBe('USE_OWN_ACCOUNT');
  });
});
