import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Plugin roles (P1-6): roles limited to subscriber + the plugin's own capabilities; plugins move
// users only between subscriber and their own roles; uninstall returns users to subscriber.

const PERMS = ['rest:register', 'users:roles:own'];
const CODE = `module.exports = { register(ctx) { const r = ctx.createRouter();
  r.post('/enroll', async (q, s) => { try { s.json(await ctx.users.setRole(q.body.userId, q.body.role)); } catch (e) { s.status(400).json({ error: e.message }); } }, { auth: 'settings:manage' });
  r.get('/course', (q, s) => s.json({ can: ctx.auth.can(q.user, 'lms:learn') }), { auth: 'lms:learn' });
  ctx.mountApiRouter('/', r); } };`;
const CAPS = [{ name: 'learn', description: 'Take courses' }];

describe('plugin roles', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookies[who] ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string, email: string, password: string) => {
    cookies[who] = ((await send('nobody', 'POST', '/api/v1/auth/login', { email, password })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const install = (manifest: Record<string, unknown>) => {
    const zip = new AdmZip();
    zip.addFile('lms/plugin.json', Buffer.from(JSON.stringify({ slug: 'lms', name: 'LMS', version: '1.0.0', entry: 'index.cjs', permissions: PERMS, capabilities: CAPS, ...manifest })));
    zip.addFile('lms/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'lms.zip');
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.admin ?? '' }, body: form });
  };
  const activate = () => send('admin', 'POST', '/api/v1/plugins/lms/toggle', { grantedPermissions: PERMS });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-roles-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('nobody', 'POST', '/api/v1/setup/install', { siteTitle: 'R', adminUsername: 'admin', adminEmail: 'a@r.test', adminPassword: 'Password123' });
    await login('admin', 'a@r.test', 'Password123');
    for (const [name, role] of [['learner', 'subscriber'], ['editor1', 'editor']] as const) {
      const res = await send('admin', 'POST', '/api/v1/users', { username: name, email: `${name}@r.test`, displayName: name, password: 'Password123!', roleId: role });
      expect(res.status).toBe(201);
      ids[name] = ((await res.json()) as { data: { user: { id: string } } }).data.user.id;
      await login(name, `${name}@r.test`, 'Password123!');
    }
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses roles with core permissions beyond subscriber, or undeclared own capabilities', async () => {
    expect((await install({ roles: [{ name: 'student', label: 'Student', capabilities: ['lms:nope'] }] })).status).toBe(400);
    expect((await install({ roles: [{ name: 'student', label: 'Student', capabilities: ['lms:learn', 'users:manage'] }] })).status).toBe(201);
    const res = await activate();
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('ROLE_CAPABILITY_NOT_ALLOWED');
  });

  it('moves subscribers into its role, which grants its capability', async () => {
    expect((await install({ roles: [{ name: 'student', label: 'Student', capabilities: ['lms:learn', 'posts:read'] }] })).status).toBe(201);
    expect((await activate()).status).toBe(200);
    // PostgreSQL has description NOT NULL, so a role declared without one must still store text.
    const conn = getDatabase();
    const { roles } = schemaFor(conn.db);
    expect((await execGet(conn.db.select().from(roles).where(eq(roles.id, 'lms-student'))))?.description).toBe('');
    expect((await send('learner', 'GET', '/api/v1/lms/course')).status).toBe(403);
    expect((await send('admin', 'POST', '/api/v1/lms/enroll', { userId: ids.learner, role: 'student' })).status).toBe(200);
    const course = await send('learner', 'GET', '/api/v1/lms/course');
    expect(course.status).toBe(200);
    expect(await course.json()).toEqual({ can: true });
  });

  it('never changes the role of other users or to other roles', async () => {
    expect((await send('admin', 'POST', '/api/v1/lms/enroll', { userId: ids.editor1, role: 'student' })).status).toBe(400);
    expect((await send('admin', 'POST', '/api/v1/lms/enroll', { userId: ids.learner, role: 'admin' })).status).toBe(400);
  });

  it('uninstall returns its users to subscriber', async () => {
    expect((await send('admin', 'DELETE', '/api/v1/plugins/lms')).status).toBe(200);
    const list = JSON.stringify(await (await send('admin', 'GET', '/api/v1/users')).json());
    expect(list).not.toContain('lms-student');
  });
});
