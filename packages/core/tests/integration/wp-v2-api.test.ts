import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { eq } from 'drizzle-orm';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('TASK 7: WordPress-Compatible REST API (/wp-json/wp/v2)', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-wpv2-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'WP Compat Site',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('renders content.rendered with headings and marks, escaping raw text', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Formatting Check',
        slug: 'formatting-check',
        status: 'published',
        contentBlocks: [
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Brew Guide' }] },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Use ' },
              { type: 'text', text: 'fresh', marks: [{ type: 'bold' }] },
              { type: 'text', text: ' beans <script>alert(1)</script>' },
            ],
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);

    const list = (await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?slug=formatting-check`)).json()) as Array<{
      content: { rendered: string };
    }>;
    const html = list[0]!.content.rendered;
    // Headings carry slug ids now (table-of-contents anchors).
    expect(html).toContain('<h2 id="brew-guide">Brew Guide</h2>');
    expect(html).toContain('<strong>fresh</strong>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('exposes /wp-json discovery index and /wp/v2/types & statuses', async () => {
    const idxRes = await fetch(`${baseUrl}/wp-json`);
    expect(idxRes.status).toBe(200);
    const idxJson = (await idxRes.json()) as { namespaces: string[]; routes: Record<string, unknown> };
    expect(idxJson.namespaces).toContain('wp/v2');
    expect(idxJson.routes['/wp/v2/posts']).toBeDefined();
    expect(idxJson.routes['/wp/v2/users/me/application-passwords']).toBeDefined();

    const typesRes = await fetch(`${baseUrl}/wp-json/wp/v2/types`);
    expect(typesRes.status).toBe(200);
    const statusesRes = await fetch(`${baseUrl}/wp-json/wp/v2/statuses`);
    expect(statusesRes.status).toBe(200);
  });

  it('supports WP posts, pages, categories, tags, _fields, _embed, context=edit, headers, and WP error format', async () => {
    // Create category and tag
    const catRes = await fetch(`${baseUrl}/wp-json/wp/v2/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'WP News', slug: 'wp-news' }),
    });
    expect(catRes.status).toBe(201);
    const cat = (await catRes.json()) as { id: string; taxonomy: string };
    expect(cat.taxonomy).toBe('category');

    const tagRes = await fetch(`${baseUrl}/wp-json/wp/v2/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Release', slug: 'release' }),
    });
    expect(tagRes.status).toBe(201);
    const tag = (await tagRes.json()) as { id: string; taxonomy: string };
    expect(tag.taxonomy).toBe('post_tag');

    // Create published post via /wp/v2/posts with status: 'publish'
    const createRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Hello WP v2',
        content: '<p>Compatible body</p>',
        excerpt: 'Short summary',
        status: 'publish',
        sticky: true,
        categories: [cat.id],
        tags: [tag.id],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as Record<string, unknown>;
    expect(created.status).toBe('publish');
    expect(created.type).toBe('post');
    expect(created.sticky).toBe(true);
    expect(created.link).toBeTypeOf('string');
    expect((created.title as { rendered: string }).rendered).toBe('Hello WP v2');
    expect((created.content as { rendered: string }).rendered).toContain('Compatible body');

    // List with pagination headers + _embed
    const listRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts?_embed=1`);
    expect(listRes.status).toBe(200);
    expect(Number(listRes.headers.get('X-WP-Total'))).toBeGreaterThanOrEqual(1);
    expect(Number(listRes.headers.get('X-WP-TotalPages'))).toBeGreaterThanOrEqual(1);
    const listJson = (await listRes.json()) as Array<Record<string, unknown>>;
    expect(listJson[0]?._embedded).toBeDefined();

    // _fields filtering
    const fieldsRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${created.id}?_fields=id,slug`);
    expect(fieldsRes.status).toBe(200);
    const fieldsJson = (await fieldsRes.json()) as Record<string, unknown>;
    expect(Object.keys(fieldsJson).sort()).toEqual(['id', 'slug']);

    // context=edit includes raw
    const editRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${created.id}?context=edit`, {
      headers: { Cookie: adminCookie },
    });
    expect(editRes.status).toBe(200);
    const editJson = (await editRes.json()) as { title: { raw?: string } };
    expect(editJson.title.raw).toBe('Hello WP v2');

    // Scheduled status mapping: future <-> scheduled
    const futRes = await fetch(`${baseUrl}/wp-json/wp/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Future Page', status: 'future', date: '2099-01-01T10:00:00Z' }),
    });
    expect(futRes.status).toBe(201);
    const futJson = (await futRes.json()) as { status: string; type: string };
    expect(futJson.status).toBe('future');
    expect(futJson.type).toBe('page');

    // WordPress error shape: { code, message, data: { status } }
    const errRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts/nonexistent-id-999`);
    expect(errRes.status).toBe(404);
    const errJson = (await errRes.json()) as { code: string; message: string; data: { status: number } };
    expect(errJson.code).toBe('rest_post_invalid_id');
    expect(errJson.data.status).toBe(404);
  });

  it('supports raw-body media upload with Content-Disposition, users, settings, and application-passwords', async () => {
    const pngBuf = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const mediaRes = await fetch(`${baseUrl}/wp-json/wp/v2/media`, {
      method: 'POST',
      headers: {
        Cookie: adminCookie,
        'Content-Type': 'image/png',
        'Content-Disposition': 'attachment; filename="wp-upload.png"',
      },
      body: new Uint8Array(pngBuf),
    });
    expect(mediaRes.status).toBe(201);
    const mediaJson = (await mediaRes.json()) as { id: string; source_url: string; mime_type: string };
    expect(mediaJson.mime_type).toBe('image/webp');
    expect(mediaJson.source_url).toContain('/uploads/');

    const meRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me`, {
      headers: { Cookie: adminCookie },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { username: string; roles: string[] };
    expect(meJson.username).toBe('admin');

    const settingsRes = await fetch(`${baseUrl}/wp-json/wp/v2/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Updated via WP v2' }),
    });
    expect(settingsRes.status).toBe(200);
    expect(((await settingsRes.json()) as { title: string }).title).toBe('Updated via WP v2');

    const createAp = (body: unknown, headers: Record<string, string> = { Cookie: adminCookie }) =>
      fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    // A new way to sign in needs the current password, as in the admin.
    expect((await createAp({ name: 'No password' })).status).toBe(403);
    expect((await createAp({ name: 'Wrong password', password: 'not-it' })).status).toBe(403);
    const apCreate = await createAp({ name: 'WP Mobile App', password: 'Password123!' });
    expect(apCreate.status).toBe(201);
    const apJson = (await apCreate.json()) as { uuid: string; password: string };
    expect(apJson.password.length).toBeGreaterThan(10);

    // Use generated WP Application Password via Basic Auth on /wp/v2/users/me
    const basicRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`admin:${apJson.password}`).toString('base64')}`,
      },
    });
    expect(basicRes.status).toBe(200);

    // An app password can neither make another one nor revoke one, even with the account password.
    const basic = { Authorization: `Basic ${Buffer.from(`admin:${apJson.password}`).toString('base64')}` };
    expect((await createAp({ name: 'Second', password: 'Password123!' }, basic)).status).toBe(403);
    expect((await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords/${apJson.uuid}`, { method: 'DELETE', headers: basic })).status).toBe(403);
  });

  it('blocks cookie-authenticated POST to /wp-json/wp/v2/posts with a foreign Origin (403 CSRF)', async () => {
    const res = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        Origin: 'https://foreign.evil.example',
      },
      body: JSON.stringify({ title: 'CSRF WP Post', status: 'draft' }),
    });
    expect(res.status).toBe(403);
  });

  it('lists only the author\'s own drafts for authors; editors and admins see all drafts', async () => {
    const json = { 'Content-Type': 'application/json' };
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { ...json, Cookie: adminCookie },
      body: JSON.stringify({ username: 'draft-author', email: 'draft-author@example.com', displayName: 'Draft Author', password: 'Password123!', roleId: 'author' }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: 'draft-author@example.com', password: 'Password123!' }),
    });
    const authorCookie = extractCookie(loginRes.headers.get('set-cookie'));
    const draft = (cookie: string, title: string) =>
      fetch(`${baseUrl}/api/v1/content/post`, {
        method: 'POST',
        headers: { ...json, Cookie: cookie },
        body: JSON.stringify({ title, status: 'draft', contentBlocks: [] }),
      });
    expect((await draft(adminCookie, 'Admin Secret Draft')).status).toBe(201);
    expect((await draft(authorCookie, 'Author Own Draft')).status).toBe(201);

    const titles = async (cookie: string) =>
      ((await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?status=draft&per_page=100`, { headers: { Cookie: cookie } })).json()) as Array<{ title: { rendered: string } }>).map((p) => p.title.rendered);

    const authorSees = await titles(authorCookie);
    expect(authorSees).toContain('Author Own Draft');
    expect(authorSees).not.toContain('Admin Secret Draft');
    expect(await titles(adminCookie)).toEqual(expect.arrayContaining(['Admin Secret Draft', 'Author Own Draft']));

    // Same rule on Mayo's own REST API (status=draft and status=all)
    const restTitles = async (cookie: string, status: string) =>
      ((await (await fetch(`${baseUrl}/api/v1/content/post?status=${status}&limit=100`, { headers: { Cookie: cookie } })).json()) as { data: { items: Array<{ title: string }> } }).data.items.map((p) => p.title);
    for (const status of ['draft', 'all']) {
      const seen = await restTitles(authorCookie, status);
      expect(seen).toContain('Author Own Draft');
      expect(seen).not.toContain('Admin Secret Draft');
    }
    expect(await restTitles(adminCookie, 'draft')).toContain('Admin Secret Draft');
  });

  it('scopes /wp/v2/users: users:manage sees all users+roles, others see only published authors without roles', async () => {
    // Create a subscriber user with no published posts
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'silent-sub',
        email: 'silent@example.com',
        displayName: 'Silent Sub',
        password: 'Password123!',
        roleId: 'subscriber',
      }),
    });

    // Admin with users:manage sees both admin and silent-sub WITH roles
    const adminListRes = await fetch(`${baseUrl}/wp-json/wp/v2/users`, {
      headers: { Cookie: adminCookie },
    });
    expect(adminListRes.status).toBe(200);
    const adminList = (await adminListRes.json()) as Array<{ slug: string; roles?: string[] }>;
    expect(adminList.some((u) => u.slug === 'silent-sub' && Array.isArray(u.roles))).toBe(true);

    // Anonymous / non-users:manage only sees authors of published posts, WITHOUT roles
    const anonListRes = await fetch(`${baseUrl}/wp-json/wp/v2/users`);
    expect(anonListRes.status).toBe(200);
    const anonList = (await anonListRes.json()) as Array<{ slug: string; roles?: unknown }>;
    expect(anonList.some((u) => u.slug === 'admin')).toBe(true);
    expect(anonList.some((u) => u.slug === 'silent-sub')).toBe(false);
    expect(anonList.every((u) => u.roles === undefined)).toBe(true);
  });

  it('paginates /wp/v2/categories and /wp/v2/tags with X-WP-Total, X-WP-TotalPages, and Link headers', async () => {
    for (let i = 1; i <= 4; i++) {
      await fetch(`${baseUrl}/wp-json/wp/v2/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: `Cat Page ${i}`, slug: `cat-page-${i}` }),
      });
    }

    const p1 = await fetch(`${baseUrl}/wp-json/wp/v2/categories?page=1&per_page=2`);
    expect(p1.status).toBe(200);
    const total = Number(p1.headers.get('X-WP-Total'));
    const totalPages = Number(p1.headers.get('X-WP-TotalPages'));
    expect(total).toBeGreaterThanOrEqual(4);
    expect(totalPages).toBe(Math.ceil(total / 2));
    expect(p1.headers.get('Link')).toContain('rel="next"');
    expect(p1.headers.get('Link')).not.toContain('rel="prev"');
    expect(((await p1.json()) as unknown[]).length).toBe(2);

    const p2 = await fetch(`${baseUrl}/wp-json/wp/v2/categories?page=2&per_page=2`);
    expect(p2.status).toBe(200);
    expect(p2.headers.get('Link')).toContain('rel="prev"');
  });

  it('exposes integer wp_id as id across wp/v2 endpoints, accepts integer IDs in URLs, and keeps UUIDs in /api/v1', async () => {
    const createPostRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'WP Integer ID Post',
        content: 'Testing integer wp_id',
        status: 'publish',
      }),
    });
    expect(createPostRes.status).toBe(201);
    const createdPost = (await createPostRes.json()) as { id: unknown; author: unknown };
    expect(typeof createdPost.id).toBe('number');
    expect(Number.isInteger(createdPost.id)).toBe(true);
    expect(typeof createdPost.author).toBe('number');

    // GET / PATCH / DELETE using integer wp_id
    const getByWpId = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${createdPost.id}`);
    expect(getByWpId.status).toBe(200);
    expect(((await getByWpId.json()) as { id: number }).id).toBe(createdPost.id);

    const patchByWpId = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${createdPost.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'WP Integer ID Post Updated' }),
    });
    expect(patchByWpId.status).toBe(200);
    expect(((await patchByWpId.json()) as { title: { rendered: string } }).title.rendered).toBe(
      'WP Integer ID Post Updated'
    );

    const deleteByWpId = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${createdPost.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(deleteByWpId.status).toBe(200);

    // Every wp/v2 resource collection & /users/me returns numeric integer IDs
    const endpoints = ['/posts', '/pages', '/categories', '/tags', '/media', '/users'];
    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}/wp-json/wp/v2${ep}`, {
        headers: { Cookie: adminCookie },
      });
      expect(res.status).toBe(200);
      const items = (await res.json()) as Array<{ id: unknown }>;
      for (const item of items) {
        expect(typeof item.id).toBe('number');
        expect(Number.isInteger(item.id)).toBe(true);
      }
    }

    const meRes = await fetch(`${baseUrl}/wp-json/wp/v2/users/me`, {
      headers: { Cookie: adminCookie },
    });
    expect(meRes.status).toBe(200);
    expect(typeof ((await meRes.json()) as { id: unknown }).id).toBe('number');

    // /api/v1 still returns UUID strings
    const v1Res = await fetch(`${baseUrl}/api/v1/content/post`, {
      headers: { Cookie: adminCookie },
    });
    expect(v1Res.status).toBe(200);
    const v1Body = (await v1Res.json()) as { data: { items: Array<{ id: unknown }> } };
    const v1Items = v1Body.data.items;
    expect(v1Items.length).toBeGreaterThan(0);
    expect(typeof v1Items[0].id).toBe('string');
    expect(String(v1Items[0].id)).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('never reuses wp_id after deleting the latest post (1, 2, 3, delete 3 -> next is 4)', async () => {
    const createPost = async (title: string) => {
      const res = await fetch(`${baseUrl}/wp-json/wp/v2/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ title, content: title, status: 'publish' }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: number };
    };

    const p1 = await createPost('Seq Post 1');
    const p2 = await createPost('Seq Post 2');
    const p3 = await createPost('Seq Post 3');
    expect(p2.id).toBe(p1.id + 1);
    expect(p3.id).toBe(p2.id + 1);

    const delRes = await fetch(`${baseUrl}/wp-json/wp/v2/posts/${p3.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);

    const p4 = await createPost('Seq Post 4');
    expect(p4.id).toBe(p3.id + 1);
  });
  it('the anonymous users list shows a public author name, never the login username', async () => {
    const json = { 'Content-Type': 'application/json' };
    expect(
      (await fetch(`${baseUrl}/api/v1/users`, {
        method: 'POST',
        headers: { ...json, Cookie: adminCookie },
        body: JSON.stringify({ username: 'zz-login-handle', email: 'pen@example.com', displayName: 'Public Pen Name', password: 'Password123!', roleId: 'editor' }),
      })).status
    ).toBe(201);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'pen@example.com', password: 'Password123!' }) });
    const penCookie = extractCookie(login.headers.get('set-cookie'));
    expect(
      (await fetch(`${baseUrl}/api/v1/content/post`, { method: 'POST', headers: { ...json, Cookie: penCookie }, body: JSON.stringify({ title: 'By the pen name', status: 'published', contentBlocks: [] }) })).status
    ).toBe(201);

    const list = (await (await fetch(`${baseUrl}/wp-json/wp/v2/users`)).json()) as Array<{ id: number; name: string; slug: string }>;
    const pen = list.find((u) => u.name === 'Public Pen Name');
    expect(pen?.slug).toBe('public-pen-name');
    expect(JSON.stringify(list)).not.toContain('zz-login-handle');
    // Managers still get the login name, for tools that sync users.
    const managed = (await (await fetch(`${baseUrl}/wp-json/wp/v2/users`, { headers: { Cookie: adminCookie } })).json()) as Array<{ slug: string }>;
    expect(managed.map((u) => u.slug)).toContain('zz-login-handle');
  });

  it('pages /wp/v2/users (per_page default/cap 100, X-WP-Total headers) for managers and public authors', async () => {
    // 105 extra published authors, inserted directly (no password hashing needed).
    const { db } = getDatabase();
    const { users, posts } = schemaFor(db);
    const seed = Array.from({ length: 105 }, (_, i) => i + 1);
    await execRun(
      db.insert(users).values(
        seed.map((i) => ({
          id: `paging-user-${i}`,
          wpId: 9000 + i,
          username: `paging-user-${i}`,
          email: `paging${i}@example.com`,
          passwordHash: 'x',
          displayName: `Paging Author ${i}`,
          roleId: 'subscriber',
        }))
      )
    );
    await execRun(
      db.insert(posts).values(
        seed.map((i) => ({
          id: `paging-post-${i}`,
          wpId: 9000 + i,
          postTypeSlug: 'post',
          title: `Paging Post ${i}`,
          slug: `paging-post-${i}`,
          contentBlocks: '[]',
          authorId: `paging-user-${i}`,
          status: 'published' as const,
        }))
      )
    );

    const pageOf = async (qs: string, cookie?: string) => {
      const res = await fetch(`${baseUrl}/wp-json/wp/v2/users${qs}`, cookie ? { headers: { Cookie: cookie } } : undefined);
      expect(res.status).toBe(200);
      return {
        items: (await res.json()) as Array<{ slug: string; name: string; roles?: string[] }>,
        total: Number(res.headers.get('X-WP-Total')),
        totalPages: Number(res.headers.get('X-WP-TotalPages')),
      };
    };

    // Manager branch: default per_page is 100, and per_page above 100 is capped at 100.
    const managedDefault = await pageOf('', adminCookie);
    expect(managedDefault.total).toBeGreaterThan(105);
    expect(managedDefault.items).toHaveLength(100);
    expect(managedDefault.totalPages).toBe(2);
    const managedCapped = await pageOf('?per_page=1000&page=1', adminCookie);
    expect(managedCapped.items).toHaveLength(100);
    const managedPage2 = await pageOf('?per_page=1000&page=2', adminCookie);
    expect(managedPage2.items).toHaveLength(managedDefault.total - 100);
    const managedSlugs = [...managedCapped.items, ...managedPage2.items].map((u) => u.slug);
    expect(new Set(managedSlugs).size).toBe(managedDefault.total);
    expect(managedPage2.items.every((u) => Array.isArray(u.roles))).toBe(true);

    // Public-author branch: same paging, published authors only, still no roles or login names.
    const publicDefault = await pageOf('');
    expect(publicDefault.total).toBeGreaterThan(105);
    expect(publicDefault.items).toHaveLength(100);
    expect(publicDefault.totalPages).toBe(2);
    const publicPage2 = await pageOf('?per_page=1000&page=2');
    expect(publicPage2.items).toHaveLength(publicDefault.total - 100);
    const publicNames = [...publicDefault.items, ...publicPage2.items].map((u) => u.name);
    expect(new Set(publicNames).size).toBe(publicDefault.total);
    expect(publicNames).toContain('Paging Author 105');
    expect([...publicDefault.items, ...publicPage2.items].every((u) => u.roles === undefined)).toBe(true);
    expect(JSON.stringify(publicPage2.items)).not.toContain('paging-user-');

    // A small page size pages within the same total.
    const small1 = await pageOf('?per_page=2&page=1', adminCookie);
    const small2 = await pageOf('?per_page=2&page=2', adminCookie);
    expect(small1.items).toHaveLength(2);
    expect(small1.totalPages).toBe(Math.ceil(small1.total / 2));
    expect(small2.items.map((u) => u.slug)).not.toEqual(expect.arrayContaining(small1.items.map((u) => u.slug)));
  });

  it('lists at most the newest 500 application passwords and passkeys', async () => {
    const { db } = getDatabase();
    const { users, applicationPasswords, passkeys } = schemaFor(db);
    const admin = await execGet(db.select({ id: users.id }).from(users).where(eq(users.username, 'admin')));
    const seed = Array.from({ length: 505 }, (_, i) => i);
    const at = (i: number) => new Date(Date.UTC(2030, 0, 1) + i * 60_000).toISOString();
    await execRun(
      db.insert(applicationPasswords).values(
        seed.map((i) => ({ id: `cap-ap-${i}`, userId: admin!.id, name: `cap-ap-${i}`, tokenHash: `hash-${i}`, createdAt: at(i) }))
      )
    );
    await execRun(
      db.insert(passkeys).values(
        seed.map((i) => ({
          id: `cap-pk-${i}`,
          userId: admin!.id,
          credentialId: `cap-cred-${i}`,
          publicKeySpki: 'x',
          name: `cap-pk-${i}`,
          createdAt: at(i),
        }))
      )
    );

    const wpList = (await (
      await fetch(`${baseUrl}/wp-json/wp/v2/users/me/application-passwords`, { headers: { Cookie: adminCookie } })
    ).json()) as Array<{ name: string }>;
    expect(wpList).toHaveLength(500);
    expect(wpList[0]?.name).toBe('cap-ap-504');

    const authList = (await (
      await fetch(`${baseUrl}/api/v1/auth/app-passwords`, { headers: { Cookie: adminCookie } })
    ).json()) as { data: Array<{ name: string }> };
    expect(authList.data).toHaveLength(500);
    expect(authList.data[0]?.name).toBe('cap-ap-504');

    const passkeyList = (await (
      await fetch(`${baseUrl}/api/v1/auth/passkeys`, { headers: { Cookie: adminCookie } })
    ).json()) as { data: Array<{ name: string }> };
    expect(passkeyList.data).toHaveLength(500);
    expect(passkeyList.data[0]?.name).toBe('cap-pk-504');
  });

});
