import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('auth/users round 18', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let ownerId = '';
  let annId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const call = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response): Promise<any> => res.json();

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r18-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'R18', adminUsername: 'owner1', adminEmail: 'o@r18.test', adminPassword: 'Password123' }, false);
    const login = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const ann = await call('POST', '/api/v1/users', { username: 'ann', email: 'ann@r18.test', displayName: 'ann', password: 'Password123', roleId: 'author' });
    expect(ann.status).toBe(201);
    annId = (await json(ann)).data.user.id;
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const { users, passkeys } = schemaFor(db);
    ownerId = (await execGet(db.select({ id: users.id }).from(users).where(eq(users.username, 'owner1'))))!.id;
    await execRun(db.insert(passkeys).values([
      { id: 'pk-1', userId: ownerId, credentialId: 'cred-1', publicKeySpki: 'x', name: 'Laptop', createdAt: new Date().toISOString() },
      { id: 'pk-2', userId: ownerId, credentialId: 'cred-2', publicKeySpki: 'x', name: 'Phone', createdAt: new Date().toISOString() },
      { id: 'pk-ann', userId: annId, credentialId: 'cred-ann', publicKeySpki: 'x', name: 'Ann key', createdAt: new Date().toISOString() },
    ]));
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses unknown fields on the remaining sign-in writes', async () => {
    expect((await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123', roleId: 'admin' }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/login/totp', { mfaTicket: 'x'.repeat(24), code: '123456', extra: 1 }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/totp/enable', { code: '123456', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/totp/recovery-codes', { password: 'Password123', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/totp/disable', { password: 'Password123', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/password-reset/request', { identifier: 'ann', extra: 1 }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/password-reset/confirm', { token: 'x'.repeat(24), newPassword: 'Password123', extra: 1 }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/passkeys/register/verify', { name: 'k', clientDataJSON: 'abc', attestationObject: 'abc', extra: 1 })).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/passkeys/login/verify', { credentialId: 'c', clientDataJSON: 'a', authenticatorData: 'b', signature: 's', extra: 1 }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/verify-email', { token: 'x'.repeat(24), extra: 1 }, false)).status).toBe(400);
    // Register: honeypot field stays known; a stray field is refused even while closed/unknown-field first.
    expect((await call('POST', '/api/v1/auth/register', { username: 'newuser', email: 'n@r18.test', displayName: 'N', password: 'Password123', roleId: 'admin' }, false)).status).toBe(400);
    const okLogin = await call('POST', '/api/v1/auth/login', { email: 'owner1', password: 'Password123' }, false);
    expect(okLogin.status).toBe(200);
  });

  it('renames own passkey, refusing duplicates and other people keys', async () => {
    const okRes = await call('PATCH', '/api/v1/auth/passkeys/pk-1', { name: 'Work laptop' });
    expect(okRes.status).toBe(200);
    expect((await json(okRes)).data).toMatchObject({ id: 'pk-1', name: 'Work laptop' });
    expect((await call('PATCH', '/api/v1/auth/passkeys/pk-1', { name: 'phone' })).status).toBe(409);
    expect((await call('PATCH', '/api/v1/auth/passkeys/pk-ann', { name: 'Stolen' })).status).toBe(404);
    expect((await call('PATCH', '/api/v1/auth/passkeys/missing', { name: 'X' })).status).toBe(404);
    expect((await call('PATCH', '/api/v1/auth/passkeys/pk-1', { name: 'Y', extra: 1 })).status).toBe(400);
    expect((await call('PATCH', '/api/v1/auth/passkeys/pk-1', { name: '   ' })).status).toBe(400);
    const list = await json(await call('GET', '/api/v1/auth/passkeys'));
    expect(list.data.find((p: { id: string }) => p.id === 'pk-1').name).toBe('Work laptop');
  });

  it('checks a password against the policy without echoing it', async () => {
    const weak = await call('POST', '/api/v1/auth/password-check', { password: 'abc' }, false);
    expect(weak.status).toBe(200);
    expect(weak.headers.get('cache-control')).toContain('no-store');
    const weakBody = await json(weak);
    expect(weakBody.data.valid).toBe(false);
    expect(weakBody.data.issues).toEqual(expect.arrayContaining(['too_short', 'needs_uppercase', 'needs_number']));
    expect(JSON.stringify(weakBody)).not.toContain('"abc"');
    const strong = await json(await call('POST', '/api/v1/auth/password-check', { password: 'Password123' }, false));
    expect(strong.data).toMatchObject({ valid: true, issues: [] });
    expect((await call('POST', '/api/v1/auth/password-check', { password: 'Password123', extra: 1 }, false)).status).toBe(400);
    expect((await call('POST', '/api/v1/auth/password-check', {}, false)).status).toBe(400);
  });

  it('answers username/email availability for admins, case-insensitively', async () => {
    const taken = await json(await call('GET', '/api/v1/users/availability?username=ANN&email=O@R18.TEST'));
    expect(taken.data.username.available).toBe(false);
    expect(taken.data.email.available).toBe(false);
    const free = await json(await call('GET', '/api/v1/users/availability?username=fresh-name'));
    expect(free.data.username.available).toBe(true);
    expect(free.data.email).toBeUndefined();
    const self = await json(await call('GET', `/api/v1/users/availability?username=ann&email=ann@r18.test&excludeUserId=${annId}`));
    expect(self.data.username.available).toBe(true);
    expect(self.data.email.available).toBe(true);
    expect((await call('GET', '/api/v1/users/availability')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/availability?username=no%20spaces')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/availability?email=not-an-email')).status).toBe(400);
    expect((await call('GET', '/api/v1/users/availability?username=ann&excludeUserId=missing')).status).toBe(404);
    expect((await call('GET', '/api/v1/users/availability?username=ann', undefined, false)).status).toBe(401);
  });

  it('exports roles as a downloadable JSON file without user data', async () => {
    const res = await call('GET', '/api/v1/users/roles/export');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('mayo-roles.json');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await json(res);
    const author = body.data.roles.find((r: { id: string }) => r.id === 'author');
    expect(author).toMatchObject({ id: 'author', builtIn: true });
    expect(author.permissions).toEqual([...author.permissions].sort());
    expect(JSON.stringify(body)).not.toContain('ann@r18.test');
    expect((await call('GET', '/api/v1/users/roles/export', undefined, false)).status).toBe(401);
  });
});
