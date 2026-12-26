import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Rights review: changes to everybody's links need `posts:edit-others`, new terms need `terms:manage` on both APIs,
// the media list of the compatibility API gives a visitor only public files, the author's sign-in name is not given
// out, and Astro themes (server code) are downloaded and deleted by a super-admin only.
describe('rights that follow the work', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-rights-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    mkdirSync(join(siteDir, 'themes', 'server-theme'), { recursive: true });
    writeFileSync(join(siteDir, 'themes', 'server-theme', 'theme.json'), JSON.stringify({ name: 'Server Theme', slug: 'server-theme', version: '1.0.0', type: 'astro' }));
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Rights', adminUsername: 'owner', adminEmail: 'owner@rights.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@rights.test', 'Password123');
    for (const [name, role, displayName] of [['contrib', 'contributor', 'Contrib'], ['writer', 'author', 'Jane Writer'], ['editor', 'editor', 'Editor'], ['admin2', 'admin', 'Admin Two']] as const) {
      expect((await call('owner', 'POST', '/api/v1/users', { username: name, email: `${name}@rights.test`, displayName, password: 'Password123!', roleId: role })).status).toBe(201);
      await login(name, `${name}@rights.test`, 'Password123!');
    }
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('changing a link in everybody\'s posts is for those who may edit other people\'s posts', async () => {
    const body = { from: 'https://old.example/a', to: 'https://new.example/a' };
    for (const who of ['contrib', 'writer']) expect((await call(who, 'POST', '/api/v1/tools/broken-links/replace', body)).status, who).toBe(403);
    for (const who of ['editor', 'owner']) expect((await call(who, 'POST', '/api/v1/tools/broken-links/replace', body)).status, who).toBe(200);
  });

  it('pages shown to visitors are renewed after a link was changed everywhere', async () => {
    const made = await call('owner', 'POST', '/api/v1/content/post', {
      title: 'Has a link', slug: 'has-a-link', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href: 'https://old.example/b' } }] }] }],
    });
    expect(made.status).toBe(201);
    const renewed = vi.spyOn(publicRouteCache, 'invalidateAll');
    const body = { from: 'https://old.example/b', to: 'https://new.example/b', apply: true };
    const done = await call('editor', 'POST', '/api/v1/tools/broken-links/replace', body);
    expect(done.status).toBe(200);
    expect(renewed).toHaveBeenCalled();
    renewed.mockRestore();
  });

  it('a new category or tag through the compatibility API needs terms:manage, like the own API', async () => {
    expect((await call('writer', 'POST', '/wp-json/wp/v2/categories', { name: 'Author Made' })).status).toBe(403);
    expect((await call('contrib', 'POST', '/wp-json/wp/v2/tags', { name: 'Contrib Made' })).status).toBe(403);
    expect((await call('editor', 'POST', '/wp-json/wp/v2/categories', { name: 'Editor Made' })).status).toBe(201);
    expect((await call('owner', 'POST', '/wp-json/wp/v2/tags', { name: 'Owner Made' })).status).toBe(201);
  });

  it('the embedded author carries a name for the page, not the sign-in name', async () => {
    const made = await call('writer', 'POST', '/api/v1/content/post', { title: 'By Jane', slug: 'by-jane', status: 'published', contentBlocks: [] });
    expect(made.status).toBe(201);
    const list = await call('', 'GET', '/wp-json/wp/v2/posts?_embed=1&per_page=100');
    const embedded = (JSON.parse(list.text) as Array<{ slug: string; _embedded?: { author: Array<{ slug: string; name: string }> } }>).find((p) => p.slug === 'by-jane')!._embedded!.author[0]!;
    expect(embedded).toMatchObject({ name: 'Jane Writer', slug: 'jane-writer' });
    expect(list.text).not.toContain('"slug":"writer"');
  });

  it('the media list of the compatibility API gives a visitor only files a public post shows', async () => {
    const { db } = getDatabase();
    const { posts, users, mediaAssets } = schemaFor(db);
    const [owner] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const asset = (id: string, fileName: string) => ({ id, fileName, originalName: fileName, mimeType: 'image/webp', fileSize: 1, uploadedBy: owner!.id, createdAt: now, variantsJson: '{}' });
    await execRun(db.insert(mediaAssets).values([asset('mA', 'public-cover.webp'), asset('mB', 'draft-only.webp'), asset('mC', 'members-only.webp'), asset('mD', 'inline-photo.webp')]));
    const post = (id: string, slug: string, extra: Record<string, unknown>) => ({ id, postTypeSlug: 'post', title: slug, slug, contentBlocks: '[]', status: 'published' as const, authorId: owner!.id, publishedAt: now, createdAt: now, updatedAt: now, ...extra });
    await execRun(
      db.insert(posts).values([
        post('pA', 'shows-cover', { featuredImageId: 'mA' }),
        post('pB', 'a-draft', { featuredImageId: 'mB', status: 'draft' }),
        post('pC', 'for-members', { featuredImageId: 'mC', visibility: 'members' }),
        post('pD', 'shows-inline', { contentBlocks: JSON.stringify([{ type: 'image', attrs: { src: '/media/inline-photo.webp' } }]) }),
      ])
    );
    const visitor = (await call('', 'GET', '/wp-json/wp/v2/media')).text;
    expect(visitor).toContain('public-cover.webp');
    expect(visitor).toContain('inline-photo.webp');
    expect(visitor).not.toContain('draft-only.webp');
    expect(visitor).not.toContain('members-only.webp');
    const subscriber = (await call('contrib', 'GET', '/wp-json/wp/v2/media')).text;
    expect(subscriber).not.toContain('draft-only.webp');
    const editor = (await call('editor', 'GET', '/wp-json/wp/v2/media')).text;
    expect(editor).toContain('draft-only.webp');
    expect(editor).toContain('members-only.webp');
  });

  it('an Astro theme (server code) is downloaded and deleted by a super-admin only', async () => {
    expect((await call('admin2', 'GET', '/api/v1/themes/server-theme/download')).status).toBe(403);
    expect((await call('admin2', 'DELETE', '/api/v1/themes/server-theme')).status).toBe(403);
    expect((await call('owner', 'GET', '/api/v1/themes/server-theme/download')).status).toBe(200);
    expect((await call('owner', 'DELETE', '/api/v1/themes/server-theme')).status).toBe(200);
  });
});
