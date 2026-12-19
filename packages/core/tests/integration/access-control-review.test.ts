import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Security review 2026-12-04: subscribers must not read form submissions (visitors' personal data),
// authors/contributors must not list or moderate everyone's comments or read others' drafts by id,
// and the public form endpoint must not reveal the notification email.
describe('access control review fixes', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-acl-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'ACL', adminUsername: 'owner', adminEmail: 'owner@acl.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@acl.test', 'Password123');
    for (const [name, role] of [['sub', 'subscriber'], ['author', 'author'], ['editor', 'editor']] as const) {
      expect((await call('owner', 'POST', '/api/v1/users', { username: name, email: `${name}@acl.test`, displayName: name, password: 'Password123!', roleId: role })).status).toBe(201);
      await login(name, `${name}@acl.test`, 'Password123!');
    }
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('form submissions are for editors and up; the public form hides the notification email', async () => {
    const created = await call('owner', 'POST', '/api/v1/forms', {
      name: 'Contact',
      slug: 'contact-acl',
      notifyEmail: 'secret-owner@acl.test',
      successMessage: 'Thanks',
      fields: [{ key: 'email', label: 'Email', type: 'email', required: true }],
    });
    expect(created.status).toBe(201);
    const id = (JSON.parse(created.text) as { data: { form: { id: string } } }).data.form.id;
    for (const who of ['sub', 'author']) {
      expect((await call(who, 'GET', `/api/v1/forms/${id}/submissions`)).status, who).toBe(403);
      expect((await call(who, 'GET', `/api/v1/forms/${id}/submissions.csv`)).status, who).toBe(403);
    }
    expect((await call('sub', 'GET', '/api/v1/forms')).status).toBe(403);
    expect((await call('author', 'GET', '/api/v1/forms')).status).toBe(200);
    expect((await call('editor', 'GET', `/api/v1/forms/${id}/submissions`)).status).toBe(200);
    // Changing a form (its notification email or fields) would route visitors' data elsewhere: editors and up.
    const edit = { name: 'Contact', slug: 'contact-acl', notifyEmail: 'author@evil.test', successMessage: 'Thanks', fields: [{ key: 'email', label: 'Email', type: 'email', required: true }] };
    expect((await call('author', 'PUT', `/api/v1/forms/${id}`, edit)).status).toBe(403);
    expect((await call('author', 'POST', '/api/v1/forms', { ...edit, slug: 'author-form' })).status).toBe(403);
    expect((await call('author', 'DELETE', `/api/v1/forms/${id}`)).status).toBe(403);
    expect((await call('editor', 'PUT', `/api/v1/forms/${id}`, { ...edit, notifyEmail: 'secret-owner@acl.test' })).status).toBe(200);
    const pub = await call('nobody', 'GET', '/api/v1/forms/contact-acl');
    expect(pub.status).toBe(200);
    expect(pub.text).not.toContain('secret-owner@acl.test');
  });

  it('only editors and up list and moderate all comments', async () => {
    expect((await call('author', 'GET', '/api/v1/comments')).status).toBe(403);
    expect((await call('author', 'PATCH', '/api/v1/comments/whatever', { status: 'approved' })).status).toBe(403);
    expect((await call('editor', 'GET', '/api/v1/comments')).status).toBe(200);
  });

  it("authors cannot read another user's draft by id", async () => {
    const draft = await call('owner', 'POST', '/api/v1/content/post', { title: 'Owner draft', slug: 'owner-draft-acl', status: 'draft', contentBlocks: [] });
    const id = (JSON.parse(draft.text) as { data: { post: { id: string } } }).data.post.id;
    expect((await call('author', 'GET', `/api/v1/content/post/${id}`)).status).toBe(403);
    expect((await call('editor', 'GET', `/api/v1/content/post/${id}`)).status).toBe(200);
    const mine = await call('author', 'POST', '/api/v1/content/post', { title: 'Mine', slug: 'author-own-draft', status: 'draft', contentBlocks: [] });
    const mineId = (JSON.parse(mine.text) as { data: { post: { id: string } } }).data.post.id;
    expect((await call('author', 'GET', `/api/v1/content/post/${mineId}`)).status).toBe(200);
  });
});
