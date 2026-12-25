import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// The plugin docs make promises plugin authors copy. These run the documented example for real.
const repo = resolve(import.meta.dirname, '../../../..');
const EXAMPLE = /(?:<!--|\{\/\*) example:the_content (?:-->|\*\/\})\r?\n+```js\r?\n([\s\S]*?)```/;
const exampleIn = (file: string) => EXAMPLE.exec(readFileSync(join(repo, file), 'utf8'))?.[1]?.replaceAll('\r\n', '\n').trim();

const PERMS = ['rest:register', 'hooks:the_content', 'hooks:transition_post_status', 'hooks:save_post', 'hooks:before_delete_post', 'hooks:deleted_post'];

describe('plugin docs contract', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, signedIn = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(signedIn ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-docs-contract-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'D', adminUsername: 'admin', adminEmail: 'a@d.test', adminPassword: 'Password123' }, false);
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@d.test', password: 'Password123' }, false)).headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const code = `const seen = []; const all = []; module.exports = { register(ctx) {
      ${exampleIn('docs/extension-api.md') ?? ''}
      ctx.hooks.on('transition_post_status', (p) => { seen.push(p); });
      for (const h of ['save_post', 'transition_post_status', 'before_delete_post', 'deleted_post']) ctx.hooks.on(h, (p) => { all.push([h, p.postId, p.postTypeSlug]); });
      const r = ctx.createRouter(); r.get('/seen', (q, s) => s.json(seen), { auth: 'settings:manage' }); r.get('/all', (q, s) => s.json(all), { auth: 'settings:manage' }); ctx.mountApiRouter('/', r);
    } };`;
    const zip = new AdmZip();
    zip.addFile('docs-demo/plugin.json', Buffer.from(JSON.stringify({ slug: 'docs-demo', name: 'Docs demo', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('docs-demo/index.cjs', Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'docs-demo.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/docs-demo/toggle', { grantedPermissions: PERMS })).status).toBe(200);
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

  it('the documented the_content example is the same in both guides', () => {
    expect(exampleIn('docs/extension-api.md')).toContain("ctx.filters.on('the_content'");
    expect(exampleIn('docs/site/src/content/docs/plugins/hooks-and-filters.mdx')).toBe(exampleIn('docs/extension-api.md'));
  });

  it('the documented the_content example adds a line without damaging the post, and every status change names the post type', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Docs post',
      slug: 'docs-post',
      status: 'draft',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'The original body' }] }],
    });
    expect(created.status).toBe(201);
    const made = (await created.json()) as { data: { id?: string; post?: { id: string } } };
    const id = made.data.id ?? made.data.post!.id;
    expect((await send('PATCH', `/api/v1/content/post/${id}`, { status: 'published' })).status).toBe(200);

    const api = await (await send('GET', `/api/v1/content/post/${id}`, undefined, false)).text();
    const wp = await (await send('GET', '/wp-json/wp/v2/posts?slug=docs-post', undefined, false)).text();
    const page = await (await send('GET', '/post/docs-post', undefined, false)).text();
    for (const [where, body] of [['api', api], ['wp-json', wp], ['page', page]] as const) {
      expect(body, where).toContain('The original body');
      expect(body, where).toContain('Thanks for reading');
      expect(body, where).not.toContain('[object Object]');
    }

    let seen: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 50 && seen.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 100));
      seen = (await (await send('GET', '/api/v1/docs-demo/seen')).json()) as typeof seen;
    }
    expect(seen).toEqual([
      expect.objectContaining({ postId: id, postTypeSlug: 'post', oldStatus: null, newStatus: 'draft' }),
      expect.objectContaining({ postId: id, postTypeSlug: 'post', oldStatus: 'draft', newStatus: 'published' }),
    ]);
  });

  it('changes made through the WordPress API fire the same hooks', async () => {
    const created = await send('POST', '/wp-json/wp/v2/posts', { title: 'From WordPress', content: 'Body', status: 'draft' });
    expect(created.status).toBe(201);
    const wpId = ((await created.json()) as { id: number }).id;
    expect((await send('PUT', `/wp-json/wp/v2/posts/${wpId}`, { status: 'publish' })).status).toBe(200);
    // Without force=true a WordPress-API delete only moves the post to the trash (scan A12); force deletes it.
    expect((await send('DELETE', `/wp-json/wp/v2/posts/${wpId}?force=true`)).status).toBe(200);

    let mine: Array<[string, string, string]> = [];
    for (let i = 0; i < 50 && mine.length < 6; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const all = (await (await send('GET', '/api/v1/docs-demo/all')).json()) as Array<[string, string, string]>;
      const last = all.findLast((e) => e[0] === 'deleted_post')?.[1];
      mine = all.filter((e) => e[1] === last);
    }
    expect(mine.map((e) => e[0]).sort()).toEqual(['before_delete_post', 'deleted_post', 'save_post', 'save_post', 'transition_post_status', 'transition_post_status']);
    expect(new Set(mine.map((e) => e[2]))).toEqual(new Set(['post']));
  });
});
