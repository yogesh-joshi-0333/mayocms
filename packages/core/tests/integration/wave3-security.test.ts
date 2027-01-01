import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { resetMfaPolicyCache } from '../../src/server/services/auth/mfa-policy.js';
import { base32Decode, currentStep, hotp } from '../../src/server/services/auth/totp-service.js';

describe('wave3 security leftovers', () => {
  let dir: string; let server: Server; let baseUrl: string; let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(init.headers ?? {}) } });
  const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => send('POST', path, body, headers);
  const loginAs = async (email: string, password: string) => {
    const res = await post('/api/v1/auth/login', { email, password });
    expect(res.status, email).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  /** Writes the MFA policy directly: a listed owner is gated out of /users, so cleanup cannot use the API. */
  const setPolicyDirect = async (roles: string[]) => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const { siteSettings } = schemaFor(db);
    const value = JSON.stringify(roles);
    await execRun(db.insert(siteSettings).values({ key: 'mfa_required_roles', value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value } }));
    resetMfaPolicyCache();
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-wave3-security-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    loadEnvConfig(true); resetRateLimiters(); resetLoginRateLimits(); resetMfaPolicyCache();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await post('/api/v1/setup/install', {
      siteTitle: 'Wave3', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    expect(install.status).toBe(200);
    cookie = await loginAs('admin', 'SuperSecret123!');
    expect(cookie).toBeTruthy();
  }, 120_000);

  afterAll(async () => {
    resetRateLimiters(); resetLoginRateLimits(); resetMfaPolicyCache();
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    loadEnvConfig(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('API-token events show in the owner security events (task 143 audit)', async () => {
    resetRateLimiters();
    const created = await post('/api/v1/auth/api-tokens', { name: 'wave3-events', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie });
    expect(created.status).toBe(201);
    const res = await call('/api/v1/auth/security-events?limit=100', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const actions = ((await res.json()).data.items as Array<{ action: string }>).map((i) => i.action);
    expect(actions).toContain('api_token.created');
  });

  it('a Bearer token cannot be extended past its 365-day cap via the app-password route (task 143)', async () => {
    resetRateLimiters();
    const bearer = (await (await post('/api/v1/auth/api-tokens', { name: 'wave3-extend', password: 'SuperSecret123!', scopes: ['posts:read'], expiresInDays: 365 }, { Cookie: cookie })).json()).data as { id: string; expiresAt: string };
    const extended = await post(`/api/v1/auth/app-passwords/${bearer.id}/extend`, { password: 'SuperSecret123!', days: 100 }, { Cookie: cookie });
    expect(extended.status).toBe(404);
    const list = (await (await call('/api/v1/auth/api-tokens', { headers: { Cookie: cookie } })).json()).data as Array<{ id: string; expiresAt: string }>;
    expect(list.find((i) => i.id === bearer.id)?.expiresAt).toBe(bearer.expiresAt);
    // A real application password still extends.
    const appPw = (await (await post('/api/v1/auth/app-passwords', { name: 'wave3-extend-app', password: 'SuperSecret123!', expiresInDays: 30 }, { Cookie: cookie })).json()).data as { id: string };
    expect((await post(`/api/v1/auth/app-passwords/${appPw.id}/extend`, { password: 'SuperSecret123!', days: 30 }, { Cookie: cookie })).status).toBe(200);
  });

  it('wrong current passwords on the profile route count toward the per-account budget', async () => {
    resetRateLimiters();
    for (let i = 0; i < 5; i++) {
      const res = await send('PATCH', '/api/v1/auth/profile', { currentPassword: 'WrongPassword123!', newPassword: 'NewSecret123!' }, { Cookie: cookie });
      expect(res.status, `profile guess ${i + 1}`).toBe(403);
      expect((await res.json()).error.code).toBe('INVALID_PASSWORD');
    }
    for (let i = 0; i < 5; i++) {
      const res = await post('/api/v1/auth/app-passwords', { name: `wave3-guess-${i}`, password: 'WrongPassword123!' }, { Cookie: cookie });
      expect(res.status, `credential guess ${i + 1}`).toBe(403);
    }
    // Ten failures in all: even the correct password waits, like wave2's credential budget.
    const over = await post('/api/v1/auth/app-passwords', { name: 'wave3-after-guesses', password: 'SuperSecret123!' }, { Cookie: cookie });
    expect(over.status).toBe(429);
    resetRateLimiters();
  });

  it('a role that must enrol in two-factor cannot mint, rotate or extend credentials first (task 143)', async () => {
    resetRateLimiters();
    const bearer = (await (await post('/api/v1/auth/api-tokens', { name: 'wave3-mfa', password: 'SuperSecret123!', scopes: ['posts:read'] }, { Cookie: cookie })).json()).data as { id: string };
    const appPw = (await (await post('/api/v1/auth/app-passwords', { name: 'wave3-mfa-app', password: 'SuperSecret123!', expiresInDays: 30 }, { Cookie: cookie })).json()).data as { id: string };
    try {
      await setPolicyDirect(['super-admin']);
      for (const [path, body] of [
        ['/api/v1/auth/api-tokens', { name: 'wave3-mfa-new', password: 'SuperSecret123!', scopes: ['posts:read'] }],
        ['/api/v1/auth/app-passwords', { name: 'wave3-mfa-new-app', password: 'SuperSecret123!' }],
        [`/api/v1/auth/api-tokens/${bearer.id}/rotate`, { password: 'SuperSecret123!' }],
        [`/api/v1/auth/app-passwords/${appPw.id}/rotate`, { password: 'SuperSecret123!' }],
        [`/api/v1/auth/app-passwords/${appPw.id}/extend`, { password: 'SuperSecret123!', days: 30 }],
      ] as const) {
        const res = await post(path, body, { Cookie: cookie });
        expect(res.status, path).toBe(403);
        expect((await res.json()).error.code, path).toBe('MFA_ENROLMENT_REQUIRED');
      }
    } finally {
      await setPolicyDirect([]);
      resetRateLimiters();
    }
  });

  it('a non-super-admin cannot weaken the two-factor policy for a stronger role', async () => {
    resetRateLimiters();
    const mk = await post('/api/v1/users', { username: 'manager1', email: 'manager1@example.com', displayName: 'Manager One', password: 'Password123!', roleId: 'admin' }, { Cookie: cookie });
    expect([200, 201]).toContain(mk.status);
    const managerCookie = await loginAs('manager1', 'Password123!');
    try {
      expect((await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: ['super-admin'] }, { Cookie: cookie })).status).toBe(200);
      const weaken = await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: [] }, { Cookie: managerCookie });
      expect(weaken.status).toBe(403);
      expect((await weaken.json()).error.code).toBe('PRIVILEGE_ESCALATION');
      const after = await call('/api/v1/users/mfa-policy', { headers: { Cookie: managerCookie } });
      expect((await after.json()).data.requiredRoles).toEqual(['super-admin']);
      // Strengthening it for a weaker role is still allowed.
      expect((await send('PUT', '/api/v1/users/mfa-policy', { requiredRoles: ['super-admin', 'editor'] }, { Cookie: managerCookie })).status).toBe(200);
    } finally {
      await setPolicyDirect([]);
      resetRateLimiters();
    }
  });

  it('five wrong codes cancel a pending two-factor setup, from any address', async () => {
    resetRateLimiters();
    const mk = await post('/api/v1/users', { username: 'totpuser', email: 'totpuser@example.com', displayName: 'Totp User', password: 'Password123!', roleId: 'author' }, { Cookie: cookie });
    expect([200, 201]).toContain(mk.status);
    const userCookie = await loginAs('totpuser', 'Password123!');
    const setup = await post('/api/v1/auth/totp/setup', { password: 'Password123!' }, { Cookie: userCookie });
    expect(setup.status).toBe(200);
    const secret = (await setup.json()).data.secret as string;
    const validCodes = () => [-1, 0, 1].map((o) => hotp(base32Decode(secret), currentStep() + o));
    for (let i = 0; i < 5; i++) {
      const wrong = ['000000', '111111', '222222', '333333'].find((c) => !validCodes().includes(c))!;
      const res = await post('/api/v1/auth/totp/enable', { code: wrong }, { Cookie: userCookie });
      expect(res.status, `wrong code ${i + 1}`).toBe(400);
    }
    // The pending secret is gone: even the right code cannot enable it now.
    const right = await post('/api/v1/auth/totp/enable', { code: hotp(base32Decode(secret), currentStep()) }, { Cookie: userCookie });
    expect(right.status).toBe(400);
    const status = await call('/api/v1/auth/totp', { headers: { Cookie: userCookie } });
    const data = (await status.json()).data as { enabled: boolean; setupPending: boolean };
    expect(data.enabled).toBe(false);
    expect(data.setupPending).toBe(false);
    resetRateLimiters();
  });
});
