import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { testDialect } from '../helpers/dialect.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// CMS-TAX-001: rename/merge/re-parent/delete terms, cycle check, terms:manage permission.
describe('term management', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const mk = async (name: string, parentId?: string) =>
    ((await (await send('POST', '/api/v1/taxonomies/category/terms', { name, parentId })).json()) as { data: { term: { id: string } } }).data.term.id;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-terms-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'T', adminUsername: 'admin', adminEmail: 'a@t.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@t.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('renames a term, and a clashing slug returns 409', async () => {
    const a = await mk('Alpha');
    await mk('Beta');
    expect((await send('PATCH', `/api/v1/taxonomies/terms/${a}`, { name: 'Alpha 2' })).status).toBe(200);
    expect((await send('PATCH', `/api/v1/taxonomies/terms/${a}`, { slug: 'beta' })).status).toBe(409);
  });

  it('rejects a parent that is a descendant with 422 PARENT_CYCLE', async () => {
    const a = await mk('Cyc A');
    const b = await mk('Cyc B', a);
    const res = await send('PATCH', `/api/v1/taxonomies/terms/${a}`, { parentId: b });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('PARENT_CYCLE');
    expect((await send('PATCH', `/api/v1/taxonomies/terms/${a}`, { parentId: a })).status).toBe(422);
  });

  it('merge leaves each post tagged with the target once', async () => {
    const a = await mk('Merge A');
    const c = await mk('Merge C');
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    const now = new Date().toISOString();
    for (const id of ['p-both', 'p-a']) {
      await sql.run("INSERT INTO posts (id, post_type_slug, title, slug, status, author_id, content_blocks, created_at, updated_at) VALUES (?, 'post', ?, ?, 'draft', (SELECT id FROM users LIMIT 1), '[]', ?, ?)", [id, id, id, now, now]);
    }
    await sql.run('INSERT INTO post_terms (post_id, term_id) VALUES (?, ?), (?, ?), (?, ?)', ['p-both', a, 'p-both', c, 'p-a', a]);
    expect((await send('POST', `/api/v1/taxonomies/terms/${a}/merge`, { targetId: c })).status).toBe(200);
    const rows = await sql.all('SELECT post_id, term_id FROM post_terms WHERE post_id IN (?, ?) ORDER BY post_id', ['p-both', 'p-a']);
    expect(rows).toEqual([{ post_id: 'p-a', term_id: c }, { post_id: 'p-both', term_id: c }]);
    expect(await sql.all('SELECT 1 FROM terms WHERE id = ?', [a])).toHaveLength(0);
  });

  it.skipIf(testDialect !== 'sqlite')('merge is all or nothing: when the last step fails nothing was moved', async () => {
    const a = await mk('Atomic A');
    const c = await mk('Atomic C');
    const conn = getDatabase(process.env.DATABASE_PATH!);
    const sql = sqlFor(conn);
    const now = new Date().toISOString();
    await sql.run("INSERT INTO posts (id, post_type_slug, title, slug, status, author_id, content_blocks, created_at, updated_at) VALUES ('p-atomic', 'post', 'p', 'p-atomic', 'draft', (SELECT id FROM users LIMIT 1), '[]', ?, ?)", [now, now]);
    await sql.run('INSERT INTO post_terms (post_id, term_id) VALUES (?, ?)', ['p-atomic', a]);
    conn.sqlite!.exec(`CREATE TRIGGER block_atomic_merge BEFORE DELETE ON terms WHEN OLD.id = '${a}' BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
    try {
      expect((await send('POST', `/api/v1/taxonomies/terms/${a}/merge`, { targetId: c })).status).toBe(500);
    } finally {
      conn.sqlite!.exec('DROP TRIGGER block_atomic_merge');
    }
    expect(await sql.all('SELECT term_id FROM post_terms WHERE post_id = ?', ['p-atomic'])).toEqual([{ term_id: a }]);
  });

  it('deleting a parent moves its children up', async () => {
    const top = await mk('Del Top');
    const mid = await mk('Del Mid', top);
    const leaf = await mk('Del Leaf', mid);
    expect((await send('DELETE', `/api/v1/taxonomies/terms/${mid}`)).status).toBe(200);
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    expect((await sql.all('SELECT parent_id FROM terms WHERE id = ?', [leaf]))[0]).toEqual({ parent_id: top });
  });

  it('pages the term list with limit/page and reports the total', async () => {
    for (const name of ['Page A', 'Page B', 'Page C']) await mk(name);
    const first = await (await send('GET', '/api/v1/taxonomies/category/terms?limit=2&page=1')).json() as {
      data: { items: Array<{ name: string }> };
      meta: { pagination: { total: number; page: number; limit: number; totalPages: number } };
    };
    expect(first.data.items).toHaveLength(2);
    expect(first.meta.pagination).toMatchObject({ page: 1, limit: 2 });
    expect(first.meta.pagination.total).toBeGreaterThanOrEqual(3);
    expect(first.meta.pagination.totalPages).toBe(Math.ceil(first.meta.pagination.total / 2));
    const second = await (await send('GET', '/api/v1/taxonomies/category/terms?limit=2&page=2')).json() as {
      data: { items: Array<{ name: string }> };
    };
    const names = new Set(first.data.items.map((i) => i.name));
    expect(second.data.items.some((i) => names.has(i.name))).toBe(false);
    const capped = await (await send('GET', '/api/v1/taxonomies/category/terms?limit=99999')).json() as {
      meta: { pagination: { limit: number } };
    };
    expect(capped.meta.pagination.limit).toBe(500);
  });

  it('seeds terms:manage for admin and editor only', async () => {
    const sql = sqlFor(getDatabase(process.env.DATABASE_PATH!));
    const rows = await sql.all("SELECT role_id FROM role_permissions WHERE permission_id = 'terms:manage' ORDER BY role_id");
    expect(rows.map((r: { role_id: string }) => r.role_id)).toEqual(['admin', 'editor', 'super-admin']);
  });
});
