import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 2: Auth, RBAC, Settings & User Management APIs', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.ASTROPRESS_BASE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'astropress-auth-'));
    process.env.ASTROPRESS_BASE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'astro-press.db');
    resetLoginRateLimits();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Complete setup first
    const setupRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Auth Test Site',
        tagline: 'Testing RBAC',
        adminUsername: 'superadmin',
        adminEmail: 'admin@test.local',
        adminPassword: 'Password123',
        databaseType: 'sqlite',
      }),
    });
    expect(setupRes.status).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.ASTROPRESS_BASE_DIR;
    else process.env.ASTROPRESS_BASE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('rejects unauthenticated /auth/me and invalid login credentials', async () => {
    const unauthRes = await fetch(`${baseUrl}/api/v1/auth/me`);
    expect(unauthRes.status).toBe(401);

    const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'WrongPassword1' }),
    });
    expect(badLogin.status).toBe(401);
    const body = (await badLogin.json()) as { error: { code: string } };
    expect(body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
  });

  it('logs in super-admin, updates white-label settings, manages users, and enforces RBAC', async () => {
    // 1. Login as Super Admin
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@test.local', password: 'Password123' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie');
    expect(setCookie).toContain('astropress_session=');
    expect(setCookie).toContain('HttpOnly');
    const adminCookie = extractCookie(setCookie);

    // 2. Verify /auth/me
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: adminCookie },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      data: { user: { username: string; role: string } };
    };
    expect(meBody.data.user.username).toBe('superadmin');
    expect(meBody.data.user.role).toBe('super-admin');

    // 3. Update white-label settings
    const putSettings = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        siteTitle: 'Agency Portal',
        siteTagline: 'White-label CMS',
        brandName: 'Agency Studio',
        primaryColor: '#10b981',
        logoUrl: 'https://example.com/logo.png',
      }),
    });
    expect(putSettings.status).toBe(200);

    const getSettings = await fetch(`${baseUrl}/api/v1/settings`);
    expect(getSettings.status).toBe(200);
    const settingsBody = (await getSettings.json()) as {
      data: { brandName: string; primaryColor: string };
    };
    expect(settingsBody.data.brandName).toBe('Agency Studio');
    expect(settingsBody.data.primaryColor).toBe('#10b981');

    // 4. Create an Author user
    const createAuthor = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'writer1',
        email: 'writer1@test.local',
        displayName: 'Jane Writer',
        password: 'AuthorPass123',
        roleId: 'author',
      }),
    });
    expect(createAuthor.status).toBe(201);

    // 5. Login as Author and verify RBAC denies admin-only endpoints
    const authorLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'writer1@test.local', password: 'AuthorPass123' }),
    });
    expect(authorLogin.status).toBe(200);
    const authorCookie = extractCookie(authorLogin.headers.get('set-cookie'));

    const forbiddenSettings = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: authorCookie },
      body: JSON.stringify({
        siteTitle: 'Hacked',
        brandName: 'Hacked',
        primaryColor: '#000000',
      }),
    });
    expect(forbiddenSettings.status).toBe(403);
    const forbiddenBody = (await forbiddenSettings.json()) as { error: { code: string } };
    expect(forbiddenBody.error.code).toBe('AUTH_FORBIDDEN');

    const forbiddenUsers = await fetch(`${baseUrl}/api/v1/users`, {
      headers: { Cookie: authorCookie },
    });
    expect(forbiddenUsers.status).toBe(403);

    // 6. Logout and verify session is revoked
    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(logoutRes.status).toBe(200);

    const postLogoutMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: adminCookie },
    });
    expect(postLogoutMe.status).toBe(401);
  });
});
