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

// #133: a plugin's manifest says what happens to its data on delete: ask (default), keep or drop.

const CONTENT = {
  postTypes: [{ slug: 'course', singular: 'Course', plural: 'Courses', icon: 'book-open', fields: [{ key: 'level', label: 'Level', type: 'select', options: ['Beginner', 'Advanced'] }] }],
  taxonomies: [{ slug: 'course_topic', name: 'Topics', hierarchical: true }],
};
const ADMIN = { menu: [{ id: 'lms', label: 'LMS', children: [{ id: 'topics', label: 'Topics', taxonomy: 'course_topic' }] }], pages: {} };

describe('plugin uninstall policy', () => {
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-uninstall-'));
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

  const deletedContent = async (res: Response) => ((await res.json()) as { data: { deletedContent: string[]; keptData?: unknown } }).data;
  const listed = async (slug: string) =>
    ((await (await send('GET', '/api/v1/plugins')).json()) as { data: { items: Array<{ slug: string; uninstallPolicy?: string }> } }).data.items.find((p) => p.slug === slug);

  it('refuses a policy that is not ask, keep or drop', async () => {
    expect((await install('bad', { uninstall: 'burn' })).status).toBe(400);
  });

  it('ask is the default, and the list says which policy a plugin has', async () => {
    expect((await install('askme', {})).status).toBe(201);
    expect((await listed('askme'))?.uninstallPolicy).toBe('ask');
    expect((await install('keeper', { uninstall: 'keep', content: CONTENT, admin: ADMIN })).status).toBe(201);
    expect((await listed('keeper'))?.uninstallPolicy).toBe('keep');
  });

  it('keep: data stays even when the admin asks to delete it', async () => {
    expect((await activate('keeper')).status).toBe(200);
    const body = await deletedContent(await send('DELETE', '/api/v1/plugins/keeper?deleteData=true'));
    expect(body.deletedContent).toEqual([]);
    expect(body.keptData).toBeDefined();
    expect((await typeSlugs()).map((t) => t.slug)).toContain('course');
  });

  it('drop: data goes even when the admin did not ask for it', async () => {
    expect((await install('dropper', { uninstall: 'drop', content: { postTypes: [{ slug: 'lesson', singular: 'Lesson', plural: 'Lessons' }] } })).status).toBe(201);
    expect((await activate('dropper')).status).toBe(200);
    const body = await deletedContent(await send('DELETE', '/api/v1/plugins/dropper'));
    expect(body.deletedContent).toEqual(['post type lesson']);
    expect((await typeSlugs()).map((t) => t.slug)).not.toContain('lesson');
  });
});
