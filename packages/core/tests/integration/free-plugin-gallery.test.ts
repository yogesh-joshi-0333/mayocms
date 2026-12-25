import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import { resolvePluginPage } from '../../src/server/services/plugins/plugin-pages.js';
import { expandShortcodes, renderShortcodeText } from '../../src/server/services/plugins/shortcodes.js';
import { getPluginData, getPluginPart } from '../../src/server/services/plugins/theme-data.js';

// The free Image Gallery plugin (free-plugins/mayo-gallery), installed from a ZIP of its folder as a site owner would.
// Pages are read through resolvePluginPage, so this needs no Astro build.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-gallery');
const SLUG = 'mayo-gallery';

describe('free plugin: Image Gallery', () => {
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
  const add = async (model: 'album' | 'photo', data: Record<string, unknown>) => {
    const res = await send('POST', `/api/v1/models/mayo_gallery_${model}`, data);
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as { id?: string; data?: { id?: string } };
    return String(body.data?.id ?? body.id);
  };
  /** The plugin page as the theme shows it, with its status. */
  const pluginPage = async (path: string) => {
    const found = await resolvePluginPage(new URL(path, baseUrl), null);
    if (found?.kind !== 'page') return { status: 0, html: '' };
    return {
      status: found.status ?? 200,
      html: found.post.contentBlocks.map((b) => String((b.attrs as { html?: unknown }).html ?? '')).join(''),
    };
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-gallery-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Studio', adminUsername: 'admin', adminEmail: 'admin@studio.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@studio.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    for (const f of readdirSync(PLUGIN_DIR)) zip.addFile(`${SLUG}/${f}`, readFileSync(join(PLUGIN_DIR, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${SLUG}.zip`);
    const upload = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: permissions });
    expect(toggle.status, await toggle.clone().text()).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows nothing until there are photos', async () => {
    expect(await renderShortcodeText('[gallery]')).toBe('');
    expect(await getPluginPart(SLUG, 'gallery')).toBe('');
    expect((await pluginPage('/gallery')).html).toContain('No photos yet.');
  });

  it('shows local pictures as linked figures with their description, by album, in order', async () => {
    const fair = await add('album', { title: 'Summer fair', slug: 'summer-fair', description: 'Our <best> day.', position: 1 });
    const empty = await add('album', { title: 'Winter', position: 2 });
    await add('photo', { image: '/uploads/2026/07/stall.webp', alt: 'A stall with "red" apples', caption: 'Market <stall>', album: fair, position: 2 });
    await add('photo', { image: '/uploads/2026/07/gate.webp', alt: 'The open gate', album: fair, position: 1 });
    await add('photo', { image: '/uploads/2026/08/sea.webp', alt: 'The sea at dusk' });
    // Not from this site's Media library: never shown.
    await add('photo', { image: 'https://tracker.example/pixel.png', alt: 'Tracker', album: fair });

    // Shortcode / block: a figure per picture linking to the full file, description as alt, escaped caption.
    const all = (await renderShortcodeText('[gallery]')) ?? '';
    expect(all).toContain(
      '<figure class="mayo-gallery-item"><a href="/uploads/2026/07/gate.webp" rel="noopener noreferrer"><img src="/uploads/2026/07/gate.webp" alt="The open gate" loading="lazy" decoding="async" /></a></figure>'
    );
    expect(all).toContain('alt="A stall with &quot;red&quot; apples"');
    expect(all).toContain('<figcaption>Market &lt;stall&gt;</figcaption>');
    expect(all).not.toContain('tracker.example');
    expect(all.match(/<img /g)).toHaveLength(3);
    expect((await renderShortcodeText('[gallery limit="1"]'))?.match(/<img /g)).toHaveLength(1);

    // One album, by address name or title; order numbers first.
    const album = (await renderShortcodeText('[gallery album="summer-fair"]')) ?? '';
    expect(album.match(/<img /g)).toHaveLength(2);
    expect(album.indexOf('gate.webp')).toBeLessThan(album.indexOf('stall.webp'));
    expect(album).not.toContain('sea.webp');
    expect((await renderShortcodeText('[gallery album="Summer Fair"]'))?.match(/<img /g)).toHaveLength(2);
    expect(await renderShortcodeText('[gallery album="no-such-album"]')).toBe('');

    // In a post: the shortcode paragraph becomes a block whose pictures survive Mayo's own rendering.
    const blocks = await expandShortcodes([{ type: 'paragraph', content: [{ type: 'text', text: '[gallery album="summer-fair"]' }] }]);
    expect(blocksToHtml(blocks as never)).toContain('<img src="/uploads/2026/07/gate.webp"');

    // /gallery: albums with their cover (first photo) and count, then photos without an album.
    const index = await pluginPage('/gallery');
    expect(index.html).toContain('<a href="/gallery/summer-fair" rel="noopener noreferrer">Summer fair (2 photos)</a>');
    expect(index.html).toContain('<img src="/uploads/2026/07/gate.webp" alt="Summer fair"');
    expect(index.html).toContain(`<a href="/gallery/${empty}" rel="noopener noreferrer">Winter (0 photos)</a>`);
    expect(index.html).toContain('<h2>More photos</h2>');
    expect(index.html.slice(index.html.indexOf('More photos'))).toContain('sea.webp');

    // /gallery/<album>: its description and photos; unknown -> 404.
    const one = await pluginPage('/gallery/summer-fair');
    expect(one.status).toBe(200);
    expect(one.html).toContain('<p>Our &lt;best&gt; day.</p>');
    expect(one.html.match(/<img /g)).toHaveLength(2);
    expect((await pluginPage(`/gallery/${empty}`)).html).toContain('No photos in this album yet.');
    expect((await pluginPage('/gallery/nothing-here')).status).toBe(404);

    // Themes: the same HTML part, and plain data.
    expect(await getPluginPart(SLUG, 'gallery', { album: 'summer-fair' })).toBe(album);
    expect(await getPluginData(SLUG, 'photos', { album: 'summer-fair' })).toEqual([
      { src: '/uploads/2026/07/gate.webp', alt: 'The open gate', caption: null, album: fair },
      { src: '/uploads/2026/07/stall.webp', alt: 'A stall with "red" apples', caption: 'Market <stall>', album: fair },
    ]);
    const albums = (await getPluginData(SLUG, 'albums')) as Array<Record<string, unknown>>;
    expect(albums.map((a) => [a.title, a.url, a.cover, a.photos])).toEqual([
      ['Summer fair', '/gallery/summer-fair', '/uploads/2026/07/gate.webp', 2],
      ['Winter', `/gallery/${empty}`, null, 0],
    ]);
  });

  it('turns the /gallery pages off from its settings', async () => {
    expect((await send('PUT', `/api/v1/plugins/${SLUG}/settings`, { gallery_page: false })).status).toBeLessThan(300);
    expect((await pluginPage('/gallery')).status).toBe(404);
    expect((await pluginPage('/gallery/summer-fair')).status).toBe(404);
    // The block still works.
    expect((await renderShortcodeText('[gallery]'))?.match(/<img /g)).toHaveLength(3);
  });

  it('shows an album with more photos than one list call gives', async () => {
    const big = await add('album', { title: 'Big' });
    for (let i = 0; i < 105; i++) await add('photo', { image: `/uploads/2026/08/p${i}.webp`, alt: `Photo ${i}`, album: big });
    expect((await renderShortcodeText('[gallery album="Big"]'))?.match(/<img /g)).toHaveLength(105);
  });
});
