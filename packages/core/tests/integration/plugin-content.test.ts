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

// P1-4: plugin post types (with fields) and taxonomies appear in the admin API, the public site,
// the WordPress API and admin menus; no takeover of existing or reserved slugs; uninstall asks.

const CONTENT = {
  postTypes: [{ slug: 'course', singular: 'Course', plural: 'Courses', icon: 'book-open', fields: [{ key: 'level', label: 'Level', type: 'select', options: ['Beginner', 'Advanced'] }] }],
  taxonomies: [{ slug: 'course_topic', name: 'Topics', hierarchical: true }],
};
const ADMIN = { menu: [{ id: 'lms', label: 'LMS', children: [{ id: 'topics', label: 'Topics', taxonomy: 'course_topic' }] }], pages: {} };

describe('plugin post types and taxonomies', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = (slug: string, manifest: Record<string, unknown>) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions: ['content:types'], ...manifest })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from('module.exports = { register() {} };'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = (slug: string) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: ['content:types'] });
  const typeSlugs = async () =>
    ((await (await send('GET', '/api/v1/schema/post-types')).json()) as { data: { items: Array<{ id: string; slug: string; fields: Array<{ id: string; fieldKey: string }> }> } }).data.items;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-content-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'C', adminUsername: 'admin', adminEmail: 'a@c.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@c.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('needs content:types and menu taxonomies it declares', async () => {
    expect((await install('lms', { permissions: [], content: CONTENT })).status).toBe(400);
    expect((await install('lms', { content: CONTENT, admin: { menu: [{ id: 'x', label: 'X', children: [{ id: 't', label: 'T', taxonomy: 'other_tax' }] }], pages: {} } })).status).toBe(400);
  });

  it('creates the type with its fields and the taxonomy; they work like any type', async () => {
    expect((await install('lms', { content: CONTENT, admin: ADMIN })).status).toBe(201);
    expect((await activate('lms')).status).toBe(200);
    expect((await typeSlugs()).find((t) => t.slug === 'course')?.fields.map((f) => f.fieldKey)).toEqual(['level']);
    expect((await send('POST', '/api/v1/taxonomies/course_topic/terms', { name: 'Design' })).status).toBe(201);
    const post = await send('POST', '/api/v1/content/course', {
      title: 'Intro to Astro',
      slug: 'intro-astro',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Course body' }] }],
      customFields: { level: 'Beginner' },
    });
    expect(post.status).toBe(201);
    expect(await (await fetch(`${baseUrl}/course/intro-astro`)).text()).toContain('Course body');
    expect(await (await fetch(`${baseUrl}/course`)).text()).toContain('Intro to Astro');
    expect(await (await fetch(`${baseUrl}/wp-json/wp/v2/course`)).text()).toContain('Intro to Astro');
    expect(JSON.stringify(await (await fetch(`${baseUrl}/wp-json/wp/v2/types`)).json())).toContain('"course"');
    const menus = ((await (await send('GET', '/api/v1/plugins/admin-pages')).json()) as { data: { menus: Array<{ items: Array<{ path: string }> }> } }).data.menus;
    expect(menus.flatMap((m) => m.items.map((i) => i.path))).toContain('/admin/taxonomies/course_topic');

    // The type belongs to the plugin: Admin → Post Types & Fields cannot change or delete it.
    const course = (await typeSlugs()).find((t) => t.slug === 'course')!;
    expect((await send('PATCH', `/api/v1/schema/post-types/${course.id}`, { pluralName: 'Lessons' })).status).toBe(409);
    expect((await send('DELETE', `/api/v1/schema/post-types/${course.id}`)).status).toBe(409);
    expect((await send('DELETE', `/api/v1/schema/fields/${course.fields[0]!.id}`)).status).toBe(409);
  });

  it('an update adds new fields; other plugins cannot take the slugs; reserved slugs are refused', async () => {
    const withHours = { ...CONTENT, postTypes: [{ ...CONTENT.postTypes[0]!, fields: [...CONTENT.postTypes[0]!.fields, { key: 'hours', label: 'Hours', type: 'number' }] }] };
    expect((await install('lms', { version: '1.1.0', content: withHours, admin: ADMIN })).status).toBe(201);
    expect((await activate('lms')).status).toBe(200);
    expect((await typeSlugs()).find((t) => t.slug === 'course')?.fields.map((f) => f.fieldKey)).toEqual(['level', 'hours']);
    expect((await install('lms2', { content: { postTypes: [{ slug: 'course', singular: 'C', plural: 'Cs' }] } })).status).toBe(201);
    expect(await (await activate('lms2')).text()).toContain('CONTENT_CONFLICT');
    expect((await install('lms3', { content: { taxonomies: [{ slug: 'category', name: 'X' }] } })).status).toBe(201);
    expect(await (await activate('lms3')).text()).toContain('reserved');
  });

  it('uninstall keeps content unless deleteData=true', async () => {
    expect((await send('DELETE', '/api/v1/plugins/lms')).status).toBe(200);
    expect((await fetch(`${baseUrl}/course/intro-astro`)).status).toBe(200);
    expect((await install('lms', { content: CONTENT, admin: ADMIN })).status).toBe(201);
    expect((await activate('lms')).status).toBe(200);
    const del = await send('DELETE', '/api/v1/plugins/lms?deleteData=true');
    expect(((await del.json()) as { data: { deletedContent: string[] } }).data.deletedContent).toEqual(['post type course', 'taxonomy course_topic']);
    expect((await fetch(`${baseUrl}/course/intro-astro`)).status).toBe(404);
    expect((await typeSlugs()).map((t) => t.slug)).toEqual(['post', 'page']);
  });
});
