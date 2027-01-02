import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { applicationPasswords, passkeys, passwordResetTokens, sessions, siteSettings, userTotp, users } from '../../src/server/db/schema.js';
import { execAll, execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

type Json = { success: boolean; data?: Record<string, unknown> & { items?: Record<string, unknown>[]; results?: Record<string, unknown>[] }; error?: { code?: string; message: string } };

describe('core auth/users round 7', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const call = async (method: string, path: string, body?: unknown, useCookie = cookie) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(useCookie ? { Cookie: useCookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { res, json: (await res.json().catch(() => ({}))) as Json };
  };
  const db = () => getDatabase(process.env.DATABASE_PATH!).db;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-auth7-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await call('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' }, '');
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'a@u.test', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    adminId = ((await login.json()) as { data: { user: { id: string } } }).data.user.id;
    for (const [username, displayName] of [['zoe', 'Zoe'], ['amy', 'Amy']] as const) {
      const { json } = await call('POST', '/api/v1/users', { username, email: `${username}@u.test`, displayName, password: 'Password123', roleId: 'author' });
      ids[username] = (json.data!.user as { id: string }).id;
    }
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('admin resets another account two-factor and ends its sessions, never their own', async () => {
    await execRun(db().insert(userTotp).values({ userId: ids.zoe, secret: 'JBSWY3DPEHPK3PXP', enabled: true }));
    await execRun(db().insert(sessions).values({ id: 'zoe-session-hash', userId: ids.zoe, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    const own = await call('POST', `/api/v1/users/${adminId}/reset-two-factor`, {});
    expect([own.res.status, own.json.error?.code]).toEqual([400, 'USE_OWN_ACCOUNT']);
    const ok = await call('POST', `/api/v1/users/${ids.zoe}/reset-two-factor`, {});
    expect(ok.res.status).toBe(200);
    expect(ok.json.data).toMatchObject({ twoFactorReset: true, sessionsRevoked: 1 });
    expect(await execGet(db().select().from(userTotp).where(eq(userTotp.userId, ids.zoe)))).toBeUndefined();
    expect(await execAll(db().select().from(sessions).where(eq(sessions.userId, ids.zoe)))).toEqual([]);
    const again = await call('POST', `/api/v1/users/${ids.zoe}/reset-two-factor`, {});
    expect([again.res.status, again.json.error?.code]).toEqual([409, 'TOTP_NOT_ENABLED']);
    expect((await call('POST', '/api/v1/users/nope/reset-two-factor', {})).res.status).toBe(404);
  });

  it('admin revokes selected credentials of an account with counts', async () => {
    await execRun(db().insert(sessions).values({ id: 'amy-session', userId: ids.amy, expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    await execRun(db().insert(applicationPasswords).values({ id: 'amy-app', userId: ids.amy, name: 'x', tokenHash: 'h'.repeat(64) }));
    await execRun(db().insert(passkeys).values({ id: 'amy-key', userId: ids.amy, credentialId: 'cred-amy', publicKeySpki: 'AA', name: 'k' }));
    expect((await call('POST', `/api/v1/users/${ids.amy}/revoke-credentials`, {})).res.status).toBe(400);
    const ok = await call('POST', `/api/v1/users/${ids.amy}/revoke-credentials`, { sessions: true, applicationPasswords: true });
    expect(ok.json.data).toMatchObject({ sessionsRevoked: 1, applicationPasswordsEnded: 1, passkeysRemoved: 0 });
    expect(await execAll(db().select().from(passkeys).where(eq(passkeys.userId, ids.amy)))).toHaveLength(1);
  });

  it('bulk resends invitations to pending accounts only, per-row results', async () => {
    const inv = await call('POST', '/api/v1/users/invite', { email: 'pending@u.test', displayName: 'Pen', roleId: 'author' });
    const pendingId = (inv.json.data!.user as { id: string }).id;
    const before = await execAll(db().select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, pendingId)));
    const { res, json } = await call('POST', '/api/v1/users/bulk-resend-invite', { ids: [pendingId, ids.amy, 'missing', pendingId] });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(json.data).toMatchObject({ resent: 1, skipped: 1, errors: 1 });
    expect(json.data!.results).toHaveLength(3);
    const after = await execAll(db().select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, pendingId)));
    expect(after).toHaveLength(1);
    expect(after[0]!.id).not.toBe(before[0]!.id);
    // List shows when the pending link stops working.
    const list = await call('GET', '/api/v1/users?search=pending@u.test');
    expect(list.json.data!.items![0]!.pendingLinkExpiresAt).toBe(after[0]!.expiresAt);
    expect((await call('POST', '/api/v1/users/bulk-resend-invite', { ids: [] })).res.status).toBe(400);
  });

  it('deleting a role can move its users to another role', async () => {
    const role = await call('POST', '/api/v1/users/roles', { id: 'helpers', name: 'Helpers', permissions: ['posts:read'] });
    expect(role.res.status).toBe(201);
    await call('PATCH', `/api/v1/users/${ids.zoe}`, { roleId: 'helpers' });
    expect((await call('DELETE', '/api/v1/users/roles/helpers')).res.status).toBe(409);
    expect((await call('DELETE', '/api/v1/users/roles/helpers?reassignTo=helpers')).res.status).toBe(400);
    expect((await call('DELETE', '/api/v1/users/roles/helpers?reassignTo=nope')).res.status).toBe(400);
    const ok = await call('DELETE', '/api/v1/users/roles/helpers?reassignTo=author');
    expect(ok.json.data).toMatchObject({ deleted: true, reassignedUsers: 1 });
    expect((await execGet(db().select().from(users).where(eq(users.id, ids.zoe))))!.roleId).toBe('author');
  });

  it('users list sorts by name/email and refuses junk sort', async () => {
    const asc = await call('GET', '/api/v1/users?sort=name&order=asc&perPage=200');
    const names = asc.json.data!.items!.map((u) => u.displayName);
    expect(names).toEqual([...names].sort((a, b) => String(a).localeCompare(String(b))));
    const desc = await call('GET', '/api/v1/users?sort=email&order=desc&perPage=200');
    const emails = desc.json.data!.items!.map((u) => String(u.email));
    expect(emails).toEqual([...emails].sort().reverse());
    expect((await call('GET', '/api/v1/users?sort=passwordHash')).res.status).toBe(400);
    expect((await call('GET', '/api/v1/users?order=sideways')).res.status).toBe(400);
  });

  it('users list accepts the column sort names it advertises (createdAt, displayName, updatedAt)', async () => {
    const byName = await call('GET', '/api/v1/users?sort=displayName&order=desc&perPage=200');
    expect(byName.res.status).toBe(200);
    const names = byName.json.data!.items!.map((u) => String(u.displayName));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)).reverse());
    for (const sort of ['createdAt', 'updatedAt']) {
      const res = await call('GET', `/api/v1/users?sort=${sort}&order=asc&perPage=200`);
      expect(res.res.status).toBe(200);
      const values = res.json.data!.items!.map((u) => String(u[sort]));
      expect(values).toEqual([...values].sort());
    }
  });

  it('pending email change can be seen and cancelled; credential delete 404s', async () => {
    await execRun(db().insert(passwordResetTokens).values({ id: 'email-change-tok', userId: adminId, tokenHash: 'e'.repeat(64), purpose: 'email_verification', expiresAt: new Date(Date.now() + 3600000).toISOString() }));
    const status = await call('GET', '/api/v1/auth/email/pending');
    expect(status.json.data).toMatchObject({ pending: true });
    const cancel = await call('DELETE', '/api/v1/auth/email/pending');
    expect(cancel.json.data).toMatchObject({ cancelled: 1 });
    expect((await call('GET', '/api/v1/auth/email/pending')).json.data).toMatchObject({ pending: false, expiresAt: null });
    expect((await call('DELETE', '/api/v1/auth/app-passwords/nope')).res.status).toBe(404);
    expect((await call('DELETE', '/api/v1/auth/passkeys/nope')).res.status).toBe(404);
  });

  it('resend verification answers the same for known pending and unknown addresses', async () => {
    await execRun(db().insert(siteSettings).values({ key: 'registration_open', value: 'true' }).onConflictDoUpdate({ target: siteSettings.key, set: { value: 'true' } }));
    const reg = await call('POST', '/api/v1/auth/register', { username: 'newmember', email: 'member@u.test', displayName: 'Member', password: 'Password123' }, '');
    expect(reg.res.status).toBe(201);
    // Registration answers before the background insert lands, so poll
    // for the member row like the token poll below (MySQL race).
    let member = await execGet(db().select().from(users).where(eq(users.email, 'member@u.test')));
    for (let i = 0; i < 50 && !member; i++) {
      await new Promise((r) => setTimeout(r, 100));
      member = await execGet(db().select().from(users).where(eq(users.email, 'member@u.test')));
    }
    expect(member).toBeTruthy();
    // The verification token row must exist before a resend can replace it;
    // poll briefly so a slower database (MariaDB/PostgreSQL) cannot leave
    // `before` empty and crash on before[0].id below.
    let before = await execAll(db().select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, member!.id)));
    for (let i = 0; i < 50 && before.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      before = await execAll(db().select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, member!.id)));
    }
    expect(before).toHaveLength(1);
    const known = await call('POST', '/api/v1/auth/resend-verification', { email: 'MEMBER@u.test' }, '');
    const unknown = await call('POST', '/api/v1/auth/resend-verification', { email: 'ghost@u.test' }, '');
    const active = await call('POST', '/api/v1/auth/resend-verification', { email: 'amy@u.test' }, '');
    expect([known.res.status, unknown.res.status, active.res.status]).toEqual([200, 200, 200]);
    expect(known.json.data).toEqual(unknown.json.data);
    expect(known.json.data).toEqual(active.json.data);
    let after = before;
    for (let i = 0; i < 50 && after[0]?.id === before[0]?.id; i++) {
      await new Promise((r) => setTimeout(r, 100));
      after = await execAll(db().select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, member!.id)));
    }
    expect(after).toHaveLength(1);
    expect(after[0]!.id).not.toBe(before[0]!.id);
    expect((await call('POST', '/api/v1/auth/resend-verification', { email: 'not-an-email' }, '')).res.status).toBe(400);
  });
});
