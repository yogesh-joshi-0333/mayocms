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
import { getSlot } from '../../src/server/theme-api.js';

const SLOT_PLUGIN = `
module.exports = {
  register(ctx) {
    ctx.site.render('head', () => '<meta name="slot-demo" content="HEAD_MARK"><meta http-equiv="refresh" content="0;url=https://evil.test"><script>alert("head")</script>');
    ctx.site.render('body:start', () => '<p>BODY_START_MARK</p>');
    ctx.site.render('body:end', () => '<p onclick="alert(1)">BODY_END_MARK</p><script>alert("x")</script><img src=x onerror=alert(2)>');
    ctx.site.render('post:after-content', (c) => '<p>AFTER_' + (c.post ? c.post.slug : 'none') + '</p>');
  }
};`;

describe('G14: plugins render sanitised HTML into public-site slots (site:render)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const upload = async (slug: string, permissions: string[], code: string) => {
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(res.status).toBe(201);
  };
  const activate = (slug: string, permissions: string[]) =>
    send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: permissions });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-slots-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Slots',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    for (const [slug, visibility] of [['open-post', 'public'], ['club-post', 'members']] as const) {
      const res = await send('POST', '/api/v1/content/post', {
        title: slug,
        slug,
        status: 'published',
        visibility,
        excerpt: 'teaser',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'body' }] }],
      });
      expect(res.status).toBe(201);
    }
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a plugin without an approved site:render permission renders nothing', async () => {
    await upload('sneaky-slots', ['hooks:the_title'], SLOT_PLUGIN.replace(/MARK/g, 'SNEAKY'));
    const res = await activate('sneaky-slots', ['hooks:the_title']);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await res.json())).toContain('site:render');
    const html = await (await fetch(`${baseUrl}/post/open-post`)).text();
    expect(html).not.toContain('SNEAKY');
  });

  it('an approved plugin renders sanitised HTML in every slot of the default theme', async () => {
    await upload('slot-demo', ['site:render'], SLOT_PLUGIN);
    expect((await activate('slot-demo', ['site:render'])).status).toBe(200);

    const res = await fetch(`${baseUrl}/post/open-post`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('<meta name="slot-demo" content="HEAD_MARK" />');
    expect(html).toMatch(/<body[^>]*>\s*<p>BODY_START_MARK<\/p>/);
    expect(html).toContain('<p>BODY_END_MARK</p>');
    expect(html).toContain('<p>AFTER_open-post</p>');
    expect(html).not.toContain('alert(');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('http-equiv="refresh"');
  });

  it('does not render after-content output for a members-only post the visitor cannot read', async () => {
    const anon = await (await fetch(`${baseUrl}/post/club-post`)).text();
    expect(anon).toContain('BODY_END_MARK');
    expect(anon).not.toContain('AFTER_club-post');
    const member = await (await fetch(`${baseUrl}/post/club-post`, { headers: { Cookie: cookie } })).text();
    expect(member).toContain('AFTER_club-post');
  });

  it('exposes slot output to Astro themes through getSlot()', async () => {
    expect(await getSlot('body:end', { path: '/' })).toBe('<p>BODY_END_MARK</p>');
    expect(await getSlot('post:after-content', { post: { id: '1', slug: 'x', title: 'X', type: 'post' } })).toBe('<p>AFTER_x</p>');
    expect(await getSlot('post:after-content', { post: { id: '1', slug: 'x', title: 'X', locked: true } })).toBe('');
    expect(await getSlot('not-a-slot')).toBe('');
  });

  it('injects slots into HTML-template themes', async () => {
    const zip = new AdmZip();
    zip.addFile('plain/theme.json', Buffer.from(JSON.stringify({ slug: 'plain', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('plain/index.html', Buffer.from('<!doctype html><html><head><title>{{siteTitle}}</title></head><body class="x"><main>{{content}}</main></body></html>'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'plain.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookie }, body: form })).status).toBe(201);
    expect((await fetch(`${baseUrl}/api/v1/themes/plain/activate`, { method: 'POST', headers: { Cookie: cookie } })).status).toBe(200);
    try {
      const html = await (await fetch(`${baseUrl}/post/open-post`)).text();
      expect(html).toContain('<meta name="slot-demo" content="HEAD_MARK" /></head>');
      expect(html).toContain('<body class="x"><p>BODY_START_MARK</p>');
      expect(html).toContain('<p>BODY_END_MARK</p></body>');
      expect(html).toContain('<p>AFTER_open-post</p>');
      expect(html).not.toContain('alert(');
      const locked = await (await fetch(`${baseUrl}/post/club-post`)).text();
      expect(locked).not.toContain('AFTER_club-post');
    } finally {
      await fetch(`${baseUrl}/api/v1/themes/default/activate`, { method: 'POST', headers: { Cookie: cookie } });
    }
  });

  it('a crashing or hanging plugin does not break the page', async () => {
    await upload(
      'broken-slots',
      ['site:render'],
      `module.exports = { register(ctx) {
        ctx.site.render('body:start', () => { throw new Error('boom'); });
        ctx.site.render('body:end', () => { for (;;) {} });
      } };`
    );
    expect((await activate('broken-slots', ['site:render'])).status).toBe(200);
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    // The healthy plugin's output is still there.
    expect(html).toContain('BODY_START_MARK');
    expect(html).toContain('BODY_END_MARK');
    const list = (await (await send('GET', '/api/v1/plugins')).json()) as {
      data: { items: Array<{ slug: string; failureCount: number }> };
    };
    expect(list.data.items.find((p) => p.slug === 'broken-slots')?.failureCount).toBeGreaterThan(0);
  });
});
