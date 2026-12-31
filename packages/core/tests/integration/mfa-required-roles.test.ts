import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
import { getDatabase } from '../../src/server/db/client.js';
import { schemaFor } from '../../src/server/db/client.js';
import { eq } from 'drizzle-orm';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetMfaPolicyCache } from '../../src/server/services/auth/mfa-policy.js';

describe('mfa_required_roles gate', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-mfa-req-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'SessList',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  const as = (method: string, path: string) => fetch(`${baseUrl}${path}`, { method, headers: { Origin: baseUrl, Cookie: cookie } });
  const setRoles = async (value: string) => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { siteSettings } = schemaFor(db);
    await execRun(db.insert(siteSettings).values({ key: 'mfa_required_roles', value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value } }));
    resetMfaPolicyCache();
  };

  it('allows everything when the setting is empty', async () => {
    expect((await as('GET', '/api/v1/users')).status).not.toBe(403);
  });

  it('blocks a listed role without 2FA outside /auth, still allows /auth/me', async () => {
    await setRoles(JSON.stringify(['super-admin']));
    const res = await as('GET', '/api/v1/users');
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MFA_ENROLMENT_REQUIRED');
    expect((await as('GET', '/api/v1/auth/me')).status).toBe(200);
  });

  it('treats a listed role without 2FA as a visitor on routes that sign in optionally', async () => {
    await setRoles(JSON.stringify(['super-admin']));
    const res = await as('GET', '/api/v1/content/post?status=draft');
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');
  });

  it('does not block a role that is not listed (comma list form)', async () => {
    await setRoles('editor, author');
    expect((await as('GET', '/api/v1/users')).status).not.toBe(403);
  });

  describe('application passwords', () => {
    let basic = '';
    const withBasic = (path: string) => fetch(`${baseUrl}${path}`, { headers: { Authorization: basic } });
    const create = () => send('POST', '/api/v1/auth/app-passwords', { name: 'Sync tool', password: 'SuperSecret123!' });

    it('work while the role is not listed', async () => {
      await setRoles('');
      const res = await create();
      expect(res.status).toBe(201);
      const { data } = (await res.json()) as { data: { token: string } };
      basic = `Basic ${Buffer.from(`admin:${data.token}`).toString('base64')}`;
      expect((await withBasic('/api/v1/users')).status).toBe(200);
      expect((await withBasic('/api/v1/content/post?status=draft')).status).toBe(200);
      expect((await withBasic('/wp-json/wp/v2/users/me')).status).toBe(200);
    });

    it('scoped credentials follow the owner role, not the scoped-token role', async () => {
      await setRoles('');
      const bearerRes = await send('POST', '/api/v1/auth/api-tokens', {
        name: 'scoped reader', password: 'SuperSecret123!', scopes: ['posts:read'],
      });
      expect(bearerRes.status).toBe(201);
      const { data: bearer } = (await bearerRes.json()) as { data: { token: string } };
      const basicRes = await send('POST', '/api/v1/auth/app-passwords', {
        name: 'scoped basic', password: 'SuperSecret123!', scopes: ['posts:read'],
      });
      expect(basicRes.status).toBe(201);
      const { data: scopedBasic } = (await basicRes.json()) as { data: { token: string } };
      const headers = [
        { Authorization: `Bearer ${bearer.token}` },
        { Authorization: `Basic ${Buffer.from(`admin:${scopedBasic.token}`).toString('base64')}` },
      ];
      for (const h of headers) {
        expect((await fetch(`${baseUrl}/api/v1/tools/dashboard-stats`, { headers: h })).status).toBe(200);
      }
      // The owner is a super-admin without 2FA: listing that role must gate
      // the scoped credentials too, even though they present roleId
      // 'scoped-token' so direct role checks cannot bypass their scopes.
      await setRoles('super-admin');
      for (const h of headers) {
        const res = await fetch(`${baseUrl}/api/v1/tools/dashboard-stats`, { headers: h });
        expect(res.status).toBe(403);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MFA_ENROLMENT_REQUIRED');
      }
    });

    it('follow the same rule as a sign-in once the role is listed', async () => {
      await setRoles('super-admin');
      const res = await withBasic('/api/v1/users');
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MFA_ENROLMENT_REQUIRED');
      expect((await withBasic('/api/v1/content/post?status=draft')).status).toBe(403);
      expect((await withBasic('/wp-json/wp/v2/users/me')).status).toBe(403);
    });

    it('cannot be created before two-factor is set up', async () => {
      await setRoles('super-admin');
      const res = await create();
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('MFA_ENROLMENT_REQUIRED');
    });

    it('work again once the person has two-factor', async () => {
      const { db } = getDatabase(process.env.DATABASE_PATH!);
      const { users, userTotp } = schemaFor(db);
      const admin = (await execGet(db.select({ id: users.id }).from(users).where(eq(users.username, 'admin'))))!;
      await execRun(db.insert(userTotp).values({ userId: admin.id, secret: 'x', enabled: true }));
      expect((await withBasic('/api/v1/users')).status).toBe(200);
    });
  });
});
