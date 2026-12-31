import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 18 plugin/API14: the built-in Form Builder API must not leak the
// notification email to authors, must refuse stray/invalid input instead of
// silently coercing or dropping it, and must keep submissions private.
describe('core r18 plugin/api14 forms hardening', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  let formId = '';

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(cookies[who] ? { Cookie: cookies[who] } : {}),
        Origin: baseUrl,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: {
      data?: { form?: { id: string; fields: unknown[] }; items?: Array<{ slug: string; notifyEmail?: string }> };
      error?: { code: string; details?: Array<{ path: string }> };
      meta?: { pagination?: { total: number; page: number; limit: number } };
    } | undefined;
    try { json = JSON.parse(text) as typeof json; } catch { json = undefined; }
    return { status: res.status, text, json, headers: res.headers };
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r18-forms-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'R18', adminUsername: 'owner', adminEmail: 'owner@r18.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@r18.test', 'Password123');
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'author', email: 'author@r18.test', displayName: 'author', password: 'Password123!', roleId: 'author' })).status).toBe(201);
    await login('author', 'author@r18.test', 'Password123!');
    const created = await call('owner', 'POST', '/api/v1/forms', {
      name: 'Contact',
      slug: 'contact-r18',
      notifyEmail: 'secret-owner@r18.test',
      successMessage: 'Thanks',
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true },
        { key: 'size', label: 'Size', type: 'select', required: false, options: ['S', 'M'] },
      ],
    });
    expect(created.status).toBe(201);
    formId = created.json!.data!.form!.id;
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('list hides notifyEmail from authors, keeps it for managers, and is private', async () => {
    const author = await call('author', 'GET', '/api/v1/forms');
    expect(author.status).toBe(200);
    expect(author.text).not.toContain('secret-owner@r18.test');
    expect(author.json!.data!.items![0]).not.toHaveProperty('notifyEmail');
    expect(author.headers.get('cache-control')).toContain('private');
    expect(author.headers.get('cache-control')).toContain('no-store');

    const owner = await call('owner', 'GET', '/api/v1/forms');
    expect(owner.text).toContain('secret-owner@r18.test');

    const stray = await call('owner', 'GET', '/api/v1/forms?bogus=1');
    expect(stray.status).toBe(400);
    expect(stray.json!.error!.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'bogus' })]));
  });

  it('public form read revalidates with ETag and refuses stray query', async () => {
    const pub = await call('nobody', 'GET', '/api/v1/forms/contact-r18');
    expect(pub.status).toBe(200);
    expect(pub.text).not.toContain('secret-owner@r18.test');
    const etag = pub.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(pub.headers.get('cache-control')).toContain('must-revalidate');
    const again = await fetch(`${baseUrl}/api/v1/forms/contact-r18`, { headers: { 'If-None-Match': etag! } });
    expect(again.status).toBe(304);
    expect((await call('nobody', 'GET', '/api/v1/forms/contact-r18?bogus=1')).status).toBe(400);
  });

  it('create/update refuse unknown keys, duplicate field keys and unusable select options', async () => {
    const base = { name: 'Bad', fields: [{ key: 'name', label: 'Name', type: 'text', required: true }] };
    for (const [label, body] of [
      ['unknown top key', { ...base, slug: 'bad-unknown', publish: true }],
      ['unknown field key', { ...base, slug: 'bad-field-key', fields: [{ ...base.fields[0], help: 'x' }] }],
      ['duplicate keys', { ...base, slug: 'bad-dupe', fields: [base.fields[0], { ...base.fields[0], label: 'Again' }] }],
      ['select without options', { ...base, slug: 'bad-select', fields: [{ key: 'size', label: 'Size', type: 'select', required: false }] }],
      ['select blank/duplicate options', { ...base, slug: 'bad-options', fields: [{ key: 'size', label: 'Size', type: 'select', required: false, options: ['S', ' S ', ''] }] }],
      ['options on text', { ...base, slug: 'bad-text-options', fields: [{ ...base.fields[0], options: ['S'] }] }],
      ['uuid-shaped slug', { ...base, slug: '123e4567-e89b-12d3-a456-426614174000' }],
      ['hyphen-only slug', { ...base, slug: '---' }],
    ] as const) {
      const res = await call('owner', 'POST', '/api/v1/forms', body);
      expect(res.status, label).toBe(400);
      expect(res.json!.error!.code, label).toBe('VALIDATION_ERROR');
      expect(Array.isArray(res.json!.error!.details), label).toBe(true);
    }
    // None of the refused forms was created.
    const list = await call('owner', 'GET', '/api/v1/forms');
    expect(list.json!.data!.items!.map((f) => f.slug).filter((s: string) => s.startsWith('bad-'))).toEqual([]);

    const badUpdate = await call('owner', 'PUT', `/api/v1/forms/${formId}`, { ...base, name: 'Contact', bogus: 1 });
    expect(badUpdate.status).toBe(400);
    const after = await call('owner', 'GET', '/api/v1/forms/contact-r18');
    expect(after.json!.data!.form!.fields).toHaveLength(2);
  });

  it('submissions: missing form 404, slug resolves, strict paging, private answers', async () => {
    expect((await call('nobody', 'POST', '/api/v1/forms/contact-r18/submit', { name: 'Ada', size: 'S' })).status).toBe(200);

    expect((await call('owner', 'GET', '/api/v1/forms/no-such-form/submissions')).status).toBe(404);
    const bySlug = await call('owner', 'GET', '/api/v1/forms/contact-r18/submissions');
    expect(bySlug.status).toBe(200);
    expect(bySlug.json!.data!.items).toHaveLength(1);
    expect(bySlug.headers.get('cache-control')).toContain('no-store');

    for (const q of ['page=0', 'page=abc', 'page=1.5', 'limit=0', 'limit=501', 'limit=abc', 'bogus=1', 'page=1&page=2']) {
      const res = await call('owner', 'GET', `/api/v1/forms/${formId}/submissions?${q}`);
      expect(res.status, q).toBe(400);
      expect(res.json!.error!.details?.length, q).toBeGreaterThan(0);
    }
    const ok = await call('owner', 'GET', `/api/v1/forms/${formId}/submissions?page=1&limit=10`);
    expect(ok.status).toBe(200);
    expect(ok.json!.meta!.pagination).toMatchObject({ page: 1, limit: 10, total: 1 });

    const csv = await call('owner', 'GET', `/api/v1/forms/${formId}/submissions.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('cache-control')).toContain('private');
    expect(csv.headers.get('cache-control')).toContain('no-store');
    expect(csv.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await call('owner', 'GET', `/api/v1/forms/${formId}/submissions.csv?bogus=1`)).status).toBe(400);
  });

  it('submit refuses non-object/array/object-valued payloads; non-string honeypot is spam', async () => {
    expect((await call('nobody', 'POST', '/api/v1/forms/contact-r18/submit', ['Ada'])).status).toBe(400);
    expect((await call('nobody', 'POST', '/api/v1/forms/contact-r18/submit', { name: { first: 'Ada' } })).status).toBe(400);
    expect((await call('nobody', 'POST', '/api/v1/forms/contact-r18/submit', { name: ['Ada'] })).status).toBe(400);

    const spam = await call('nobody', 'POST', '/api/v1/forms/contact-r18/submit', { name: 'Bot', _hp: 12345 });
    expect(spam.status).toBe(200);
    const subs = await call('owner', 'GET', `/api/v1/forms/${formId}/submissions`);
    expect(subs.json!.meta!.pagination!.total).toBe(1);
    expect(subs.text).not.toContain('Bot');
    expect(subs.text).not.toContain('[object Object]');
  });

  it('delete refuses stray query/body and does not delete', async () => {
    expect((await call('owner', 'DELETE', `/api/v1/forms/${formId}?force=1`)).status).toBe(400);
    expect((await call('owner', 'DELETE', `/api/v1/forms/${formId}`, { force: true })).status).toBe(400);
    expect((await call('nobody', 'GET', '/api/v1/forms/contact-r18')).status).toBe(200);
  });
});
