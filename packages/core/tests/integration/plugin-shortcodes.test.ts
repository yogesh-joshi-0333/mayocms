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
import { expandShortcodes } from '../../src/server/theme-api.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Shortcodes (P1-7): a paragraph that is only [name ...] becomes the plugin's sanitised HTML on the
// public page, the REST and WordPress APIs, and in visual-editor `shortcode` widgets.

const CODE = `module.exports = { register(ctx) {
  ctx.shortcodes.add('pricing', ({ attrs, post }) =>
    '<p>Plan ' + attrs.plan + ' for ' + (post ? post.title : 'none') + '</p><script>alert(1)</script><a href="javascript:alert(2)" onclick="x()">x</a>');
} };`;

describe('plugin shortcodes', () => {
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
  const install = (slug: string, permissions: string[], extra: Record<string, unknown> = {}, code = CODE) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions, ...extra })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = (slug: string, permissions: string[]) => send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-shortcodes-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('needs the shortcodes permission and a free name', async () => {
    expect((await install('nope', ['rest:register'])).status).toBe(201);
    expect(JSON.stringify(await (await activate('nope', ['rest:register'])).json())).toContain('lacks permission \\"shortcodes\\"');
    expect((await install('prices', ['shortcodes'])).status).toBe(201);
    expect((await activate('prices', ['shortcodes'])).status).toBe(200);
    expect((await install('prices2', ['shortcodes'])).status).toBe(201);
    expect(await (await activate('prices2', ['shortcodes'])).text()).toContain('already provided by the plugin');
  });

  it('expands standalone shortcodes on the page, REST and WordPress API, sanitised', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Plans',
      slug: 'plans',
      status: 'published',
      contentBlocks: [para('Intro'), para('[pricing plan="pro"]'), para('[unknown x=1]'), para('Inline [pricing plan=x] stays text')],
    });
    expect(created.status).toBe(201);
    const page = await (await fetch(`${baseUrl}/post/plans`)).text();
    expect(page).toContain('Plan pro for Plans');
    expect(page).toContain('[unknown x=1]');
    expect(page).toContain('Inline [pricing plan=x] stays text');
    for (const bad of ['<script>alert(1)', 'javascript:alert', 'onclick=']) expect(page).not.toContain(bad);

    const id = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;
    const rest = await (await send('GET', `/api/v1/content/post/${id}`)).text();
    expect(rest).toContain('"rawHtml"');
    const wp = await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?slug=plans`)).text();
    expect(wp).toContain('Plan pro for Plans');
    expect(wp).not.toContain('<script>alert(1)');
  });

  it('gives themes that render stored blocks themselves the same HTML', async () => {
    const [block, plain] = await expandShortcodes([para('[pricing plan="pro"]'), para('Text')]);
    expect(block).toMatchObject({ type: 'rawHtml', attrs: { html: expect.stringContaining('Plan pro') } });
    expect(plain).toEqual(para('Text'));
  });

  it('fills shortcode widgets in visual-editor layouts', async () => {
    const html = '<section><div data-mayo-widget="shortcode" data-mayo-shortcode=\'[pricing plan="team"]\'></div></section>';
    expect((await send('POST', '/api/v1/content/page', { title: 'Designed', slug: 'designed', status: 'published', contentBlocks: [{ type: 'design', attrs: { id: 'd1', layout: 'full', html, css: '' } }] })).status).toBe(201);
    const page = await (await fetch(`${baseUrl}/designed`)).text();
    expect(page).toContain('Plan team for Designed');
    expect(page).not.toContain('<script>alert(1)');
  });

  it('GET /plugins/blocks: signed-in only, lists a block only while its own plugin is active and owns the shortcode', async () => {
    const blocks = [
      { name: 'box', label: 'Box', shortcode: 'box', fields: [{ key: 'title', label: 'Title' }] },
      { name: 'ghost', label: 'Ghost', shortcode: 'pricing' }, // owned by "prices", not by this plugin
    ];
    const code = "module.exports = { register(ctx) { ctx.shortcodes.add('box', ({ attrs }) => '<p>' + attrs.title + '</p>'); } };";
    expect((await install('boxes', ['shortcodes'], { blocks }, code)).status).toBe(201);
    const list = async () => ((await (await send('GET', '/api/v1/plugins/blocks')).json()) as { data: { items: Array<{ name: string; plugin: string }> } }).data.items;
    expect(await list()).toEqual([]);

    expect((await activate('boxes', ['shortcodes'])).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/plugins/blocks`)).status).toBe(401);
    expect((await list()).map((b) => `${b.plugin}/${b.name}`)).toEqual(['boxes/box']);

    expect((await activate('boxes', [])).status).toBe(200); // toggles it off again
    expect(await list()).toEqual([]);
  });
});
