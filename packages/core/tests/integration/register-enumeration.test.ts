import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { rawQuery } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

describe('registration does not reveal which emails or usernames exist', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const register = async (username: string, email: string, password = 'MemberPass123!') => {
    resetRateLimiters();
    const res = await send('POST', '/api/v1/auth/register', { username, email, displayName: username, password }, false);
    return { status: res.status, body: ((await res.json()) as { data: unknown }).data };
  };
  /** The mail goes out after the answer (waiting for it would show which addresses are new). */
  const tokenFor = async (email: string, count = 1) => {
    for (let i = 0; i < 100 && outbox.filter((m) => m.to === email).length < count; i++) await new Promise((r) => setTimeout(r, 20));
    const mails = outbox.filter((m) => m.to === email);
    return mails[mails.length - 1]?.text.match(/token=([a-zA-Z0-9_-]+)/)?.[1];
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-register-enum-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Reg',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(
      (await send('PUT', '/api/v1/settings', {
        siteTitle: 'Reg',
        siteTagline: 't',
        brandName: 'Mayo',
        primaryColor: '#2563eb',
        registrationOpen: true,
      })).status
    ).toBe(200);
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

  it('answers 201 the same way for new, taken, and verified accounts', async () => {
    const fresh = await register('bob', 'bob@example.com');
    expect(fresh.status).toBe(201);
    expect(await tokenFor('bob@example.com')).toBeTruthy();
    const mailCount = outbox.length;

    expect(await register('bobby', 'bob@example.com')).toEqual(fresh); // pending email, < 24h
    expect(await register('bob', 'other@example.com')).toEqual(fresh); // taken username
    expect(await register('newadmin', 'admin@example.com')).toEqual(fresh); // verified account
    await new Promise((r) => setTimeout(r, 200));
    expect(outbox.length).toBe(mailCount);
  });

  it('replaces a never-verified account older than 24h with a fresh sign-up', async () => {
    await register('carol', 'carol@example.com', 'SquatterPass123!');
    const staleToken = await tokenFor('carol@example.com');
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await rawQuery('UPDATE users SET created_at = ? WHERE email = ?', [dayAgo, 'carol@example.com']);

    expect((await register('carol2', 'carol@example.com', 'RealOwnerPass123!')).status).toBe(201);
    const freshToken = await tokenFor('carol@example.com', 2);
    expect(freshToken).toBeTruthy();
    expect(freshToken).not.toBe(staleToken);
    expect((await send('POST', '/api/v1/auth/verify-email', { token: staleToken }, false)).status).not.toBe(200);
    // The password typed by the sign-up is not kept: the mailed link asks for a new one.
    resetRateLimiters();
    expect((await send('POST', '/api/v1/auth/login', { email: 'carol2', password: 'RealOwnerPass123!' }, false)).status).not.toBe(200);
    expect((await send('POST', '/api/v1/auth/password-reset/confirm', { token: staleToken, newPassword: 'Another12345!' }, false)).status).toBe(400);
    expect((await send('POST', '/api/v1/auth/password-reset/confirm', { token: freshToken, newPassword: 'RealOwnerPass123!' }, false)).status).toBe(200);
    resetRateLimiters();
    expect((await send('POST', '/api/v1/auth/login', { email: 'carol2', password: 'RealOwnerPass123!' }, false)).status).toBe(200);
    expect((await send('POST', '/api/v1/auth/login', { email: 'carol', password: 'SquatterPass123!' }, false)).status).not.toBe(200);
  });

  it('without email set up it says the owner has to approve, and the owner can', async () => {
    setMailTransport(null);
    const smtp = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    try {
      const fresh = await register('erin', 'erin@example.com');
      expect(fresh).toMatchObject({ status: 201, body: { message: expect.stringContaining('approve') } });
      expect(await register('erin2', 'admin@example.com')).toEqual(fresh);

      const signIn = () => send('POST', '/api/v1/auth/login', { email: 'erin@example.com', password: 'MemberPass123!' }, false);
      // The account is written after the answer.
      const waiting = await vi.waitFor(async () => {
        const res = await signIn();
        expect(res.status).toBe(403);
        return res;
      }, { timeout: 5000, interval: 100 });
      expect(((await waiting.json()) as { error: { message: string } }).error.message).toContain('not confirmed yet');

      const list = (await (await send('GET', '/api/v1/users?search=erin')).json()) as { data: { items: { id: string; selfSignUp: boolean }[] } };
      expect(list.data.items).toEqual([expect.objectContaining({ selfSignUp: true })]);
      const id = list.data.items[0]!.id;
      expect((await send('PATCH', `/api/v1/users/${id}`, { status: 'active' })).status).toBe(200);
      expect((await signIn()).status).toBe(200);

      expect((await send('PATCH', `/api/v1/users/${id}`, { status: 'suspended' })).status).toBe(200);
      expect(((await (await signIn()).json()) as { error: { message: string } }).error.message).toContain('switched off');
    } finally {
      if (smtp !== undefined) process.env.SMTP_HOST = smtp;
    }
  });
});
