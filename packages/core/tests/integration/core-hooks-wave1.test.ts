import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// P1-2 wave 1: a plugin receives each new core action with a safe payload (no emails or passwords).

const HOOKS = [
  'created_term',
  'delete_term',
  'comment_post',
  'transition_comment_status',
  'delete_comment',
  'profile_update',
  'set_user_role',
  'delete_user',
  'wp_login_failed',
  'form_submitted',
  'updated_option',
  'save_post_post',
  'before_delete_post',
];

describe('core hooks wave 1', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, c: string = cookie) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: c },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const data = async <T>(res: Promise<Response>) => ((await (await res).json()) as { data: T }).data;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-hooks-wave1-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'H', adminUsername: 'admin', adminEmail: 'a@h.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@h.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('delivers each hook to a plugin, without emails or passwords', async () => {
    const code = `const log = []; module.exports = { register(ctx) {
      for (const h of ${JSON.stringify(HOOKS)}) ctx.hooks.on(h, (p) => { log.push([h, p]); });
      const r = ctx.createRouter(); r.get('/log', (q, s) => s.json(log), { auth: 'user' }); ctx.mountApiRouter('/', r); } };`;
    const perms = ['rest:register', ...HOOKS.map((h) => `hooks:${h}`)];
    const zip = new AdmZip();
    zip.addFile('spy/plugin.json', Buffer.from(JSON.stringify({ slug: 'spy', name: 'spy', version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile('spy/index.cjs', Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'spy.zip');
    expect((await fetch(`${base}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: base, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/spy/toggle', { grantedPermissions: perms })).status).toBe(200);

    const { term } = await data<{ term: { id: string } }>(send('POST', '/api/v1/taxonomies/category/terms', { name: 'News' }));
    await send('DELETE', `/api/v1/taxonomies/terms/${term.id}`);
    const { post } = await data<{ post: { id: string } }>(send('POST', '/api/v1/content/post', { title: 'Hello', slug: 'hello-h', status: 'published', contentBlocks: [] }));
    const comment = await data<{ id: string }>(send('POST', '/api/v1/comments', { postId: post.id, authorName: 'Ann', authorEmail: 'ann@x.test', content: 'Nice post' }, ''));
    await send('PATCH', `/api/v1/comments/${comment.id}`, { status: 'spam' });
    await send('DELETE', `/api/v1/comments/${comment.id}`);
    const { user } = await data<{ user: { id: string } }>(send('POST', '/api/v1/users', { username: 'bobby', email: 'bob@h.test', displayName: 'Bob', password: 'Password123!', roleId: 'author' }));
    await send('PATCH', `/api/v1/users/${user.id}`, { roleId: 'editor' });
    await send('DELETE', `/api/v1/users/${user.id}`);
    await send('POST', '/api/v1/auth/login', { email: 'a@h.test', password: 'wrong-password' }, '');
    const created = await data<{ form: { id: string } }>(send('POST', '/api/v1/forms', { name: 'Contact', slug: 'contact-h', fields: [{ key: 'email', label: 'Email', type: 'email', required: true }] }));
    await send('POST', `/api/v1/forms/${created.form.id}/submit`, { email: 'visitor@x.test' }, '');
    await send('PUT', '/api/v1/settings', { siteTitle: 'H', siteTagline: 'New tagline', brandName: 'H', primaryColor: '#2563eb' });
    await send('DELETE', `/api/v1/content/post/${post.id}`);
    await new Promise((r) => setTimeout(r, 400));

    const log = (await (await send('GET', '/api/v1/spy/log')).json()) as Array<[string, unknown]>;
    const seen = new Set(log.map(([h]) => h));
    for (const h of HOOKS) expect(seen.has(h), h).toBe(true);
    const all = JSON.stringify(log);
    for (const secret of ['ann@x.test', 'bob@h.test', 'wrong-password', 'Password123']) expect(all).not.toContain(secret);
  });
});
