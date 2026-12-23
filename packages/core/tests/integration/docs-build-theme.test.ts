import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import express from 'express';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { handleCustomThemeRequest } from '../../src/server/services/themes/theme-service.js';

// The "Build a theme in 30 minutes" tutorial must work as written: every file is taken from the page,
// zipped, uploaded and activated, and each page the tutorial promises is checked.
const repo = resolve(import.meta.dirname, '../../../..');
const docsDir = join(repo, 'docs', 'site');
const page = readFileSync(join(docsDir, 'src', 'content', 'docs', 'themes', 'build-a-theme.mdx'), 'utf8');
const FILES = ['theme.json', 'index.html', 'post.html', 'archive.html', 'assets/style.css'];

function codeBlock(title: string): string {
  const escaped = title.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const match = page.match(new RegExp('^( *)```\\w+ title="' + escaped + '"\\n([\\s\\S]*?)\\n\\1```', 'm'));
  if (!match) throw new Error(`No code block titled ${title}`);
  const indent = match[1]!;
  return match[2]!.split('\n').map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line)).join('\n');
}

describe('docs: build a theme tutorial', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  // Public pages are served by the theme dispatcher, which the app only mounts next to a built Astro
  // front end; mount it on its own so the test does not depend on a build.
  let site: Server;
  let siteUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const manifest = JSON.parse(codeBlock('theme.json')) as { slug: string };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-build-theme-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Inkwell',
      tagline: 'Notes on paper',
      adminUsername: 'admin',
      adminEmail: 'a@s.test',
      adminPassword: 'Password123',
      branding: { brandName: 'Inkwell Co', primaryColor: '#aa3300' },
    });
    const front = express();
    front.use((req, res, next) => {
      void handleCustomThemeRequest(getDatabase(process.env.DATABASE_PATH!).db, req, res, next).catch(next);
    });
    site = front.listen(0);
    await new Promise<void>((r) => site.once('listening', () => r()));
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => site.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('is in the docs sidebar', () => {
    expect(readFileSync(join(docsDir, 'astro.config.mjs'), 'utf8')).toContain("slug: 'themes/build-a-theme'");
  });

  it('uploads, activates and renders home, post, archive and the stylesheet as the page says', async () => {
    const zip = new AdmZip();
    for (const file of FILES) zip.addFile(`${manifest.slug}/${file}`, Buffer.from(codeBlock(file)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'paper.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status, await up.clone().text()).toBe(201);
    // A complete tutorial theme gets no "missing post.html"-style warnings.
    const uploaded = (await up.json()) as { data?: { theme?: { warnings?: string[] } } };
    expect(uploaded.data?.theme?.warnings ?? []).toEqual([]);
    const on = await fetch(`${baseUrl}/api/v1/themes/${manifest.slug}/activate`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie } });
    expect(on.status, await on.clone().text()).toBe(200);

    expect((await send('POST', '/api/v1/content/post', {
      title: 'First <Ink>',
      slug: 'first-ink',
      status: 'published',
      excerpt: 'A short teaser.',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body of the first post.' }] }],
    })).status).toBe(201);
    expect((await send('POST', '/api/v1/schema/post-types', { slug: 'recipes', singularName: 'Recipe', pluralName: 'Recipes', hasArchive: true })).status).toBe(201);
    expect((await send('POST', '/api/v1/content/recipes', { title: 'Tomato Soup', slug: 'tomato-soup', status: 'published' })).status).toBe(201);

    const home = await (await fetch(`${siteUrl}/`)).text();
    expect(home).toContain('<main class="paper-home">');
    expect(home).toContain('<title>Inkwell · Notes on paper</title>');
    expect(home).toContain('style="--brand: #aa3300"');
    expect(home).toContain('href="/post/first-ink"');
    expect(home).toContain('First &lt;Ink&gt;');
    expect(home).toContain('A short teaser.');
    expect(home).toContain('<footer class="paper-footer">Inkwell Co</footer>');

    const post = await (await fetch(`${siteUrl}/post/first-ink`)).text();
    expect(post).toContain('<main class="paper-post">');
    expect(post).toContain('<title>First &lt;Ink&gt; · Inkwell</title>');
    expect(post).toContain('Body of the first post.');

    const archive = await (await fetch(`${siteUrl}/recipes`)).text();
    expect(archive).toContain('<main class="paper-archive">');
    expect(archive).toContain('<h1>Recipes</h1>');
    expect(archive).toContain('Tomato Soup');

    const css = await fetch(`${siteUrl}/theme-assets/style.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toContain('border-bottom: 3px solid var(--brand, #222);');
  });
});
