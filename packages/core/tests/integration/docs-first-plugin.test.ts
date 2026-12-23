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
import { getSlot } from '../../src/server/theme-api.js';

// The "Your first plugin in 30 minutes" tutorial must work as written: its plugin.json and
// index.cjs are taken from the page, installed, and every output the page promises is checked.
const repo = resolve(import.meta.dirname, '../../../..');
const docsDir = join(repo, 'docs', 'site');
const page = readFileSync(join(docsDir, 'src', 'content', 'docs', 'plugins', 'first-plugin.mdx'), 'utf8');

function codeBlock(title: string): string {
  const match = page.match(new RegExp('^( *)```\\w+ title="' + title.replace('.', '\\.') + '"\\n([\\s\\S]*?)\\n\\1```', 'm'));
  if (!match) throw new Error(`No code block titled ${title}`);
  const indent = match[1]!;
  return match[2]!.split('\n').map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line)).join('\n');
}

describe('docs: your first plugin tutorial', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const manifest = JSON.parse(codeBlock('plugin.json')) as { slug: string; permissions: string[] };
  const code = codeBlock('index.cjs');

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-first-plugin-'));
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

  it('is in the docs sidebar', () => {
    expect(readFileSync(join(docsDir, 'astro.config.mjs'), 'utf8')).toContain("slug: 'plugins/first-plugin'");
  });

  it('installs, activates and shows the notice in the slot, shortcode and route', async () => {
    const zip = new AdmZip();
    zip.addFile(`${manifest.slug}/plugin.json`, Buffer.from(codeBlock('plugin.json')));
    zip.addFile(`${manifest.slug}/index.cjs`, Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'notice-bar.zip');
    const up = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    const on = await send('POST', `/api/v1/plugins/${manifest.slug}/toggle`, { grantedPermissions: manifest.permissions });
    expect(on.status, await on.clone().text()).toBe(200);

    // Nothing saved yet: quiet.
    expect(await (await fetch(`${baseUrl}/api/v1/notice-bar/notice`)).json()).toEqual({ text: '' });

    const saved = await send('PUT', `/api/v1/plugins/${manifest.slug}/settings`, { text: 'Sale <today>', enabled: true });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await (await fetch(`${baseUrl}/api/v1/notice-bar/notice`)).json()).toEqual({ text: 'Sale <today>' });

    const post = await send('POST', '/api/v1/content/post', {
      title: 'Hello',
      slug: 'hello',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: '[notice]' }] }],
    });
    expect(post.status).toBe(201);
    // The slot every theme shows at the top of <body>.
    expect(await getSlot('body:start', { path: '/' })).toBe('<p><span class="notice-bar">Sale &lt;today&gt;</span></p>');

    // The shortcode, as served by the WordPress-compatible API.
    const wp = await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?slug=hello`)).text();
    expect(wp).toContain('notice-bar\\">Sale &lt;today&gt;');
    expect(wp).not.toContain('[notice]');

    expect((await send('PUT', `/api/v1/plugins/${manifest.slug}/settings`, { enabled: false })).status).toBe(200);
    expect(await (await fetch(`${baseUrl}/api/v1/notice-bar/notice`)).json()).toEqual({ text: '' });
    expect(await getSlot('body:start', { path: '/' })).toBe('');
    expect(await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?slug=hello`)).text()).not.toContain('notice-bar');
  });
});
