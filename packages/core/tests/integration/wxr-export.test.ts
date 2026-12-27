import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { exportWxrChunks, exportWxrXml } from '../../src/server/services/importer/wxr-exporter.js';
import { exportJsonChunks } from '../../src/server/services/importer/json-exporter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('B3: WXR 1.2 XML export & round-trip import (C24)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(auth && cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b3-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'WXR Site',
        tagline: 'Export test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      false
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('exports WXR 1.2 XML with posts, pages, terms, authors, comments and round-trips through WXR import', async () => {
    const catRes = await send('POST', '/api/v1/taxonomies/category/terms', { name: 'Engineering', slug: 'engineering' });
    expect(catRes.status).toBe(201);
    const catId = ((await catRes.json()) as { data: { term: { id: string } } }).data.term.id;

    const tagRes = await send('POST', '/api/v1/taxonomies/post_tag/terms', { name: 'Release', slug: 'release' });
    expect(tagRes.status).toBe(201);
    const tagId = ((await tagRes.json()) as { data: { term: { id: string } } }).data.term.id;

    const postRes = await send('POST', '/api/v1/content/post', {
      title: 'Exported Story',
      slug: 'exported-story',
      status: 'published',
      termIds: [catId, tagId],
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body from blocks.' }] }],
    });
    expect(postRes.status).toBe(201);
    const postId = ((await postRes.json()) as { data: { post: { id: string } } }).data.post.id;

    await send('POST', '/api/v1/content/page', {
      title: 'Draft About',
      slug: 'draft-about',
      status: 'draft',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Draft page.' }] }],
    });

    await send(
      'POST',
      '/api/v1/comments',
      { postId, authorName: 'Reader', authorEmail: 'reader@example.com', content: 'Nice export!' },
      false
    );

    const exportRes = await send('GET', '/api/v1/tools/export?format=wxr');
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toContain('xml');
    const xml = await exportRes.text();

    expect(xml).toContain('<wp:wxr_version>1.2</wp:wxr_version>');
    expect(xml).toContain('<wp:author_login>admin</wp:author_login>');
    expect(xml).toContain('<wp:category_nicename>engineering</wp:category_nicename>');
    expect(xml).toContain('<wp:tag_slug>release</wp:tag_slug>');
    expect(xml).toContain('Exported Story');
    expect(xml).toContain('<p>Body from blocks.</p>');
    expect(xml).toContain('<wp:comment_author><![CDATA[Reader]]></wp:comment_author>');

    // Delete the original post, then re-import the WXR XML to verify round-trip
    await send('DELETE', `/api/v1/content/post/${postId}?force=true`);

    const form = new FormData();
    form.append('file', new Blob([xml], { type: 'application/xml' }), 'export.xml');
    const importRes = await fetch(`${baseUrl}/api/v1/tools/import`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(importRes.status).toBe(200);

    const postsAfter = (await (await send('GET', '/api/v1/content/post')).json()) as {
      data: { items: Array<{ id: string; title: string; slug: string; status: string }> };
    };
    const reimported = postsAfter.data.items.find((p) => p.slug === 'exported-story');
    expect(reimported).toBeDefined();
    expect(reimported?.title).toBe('Exported Story');
    expect(reimported?.status).toBe('published');
  });
  it('round-trips visibility, statuses and tricky text, and exports only what is needed', async () => {
    await send('POST', '/api/v1/users', {
      username: 'lurker',
      email: 'lurker@example.com',
      displayName: 'Lurker',
      password: 'UserSecret123!',
      roleId: 'editor',
    });

    const tricky = 'a < b and <b>not bold</b> and ]]> end';
    const make = async (slug: string, extra: Record<string, unknown>) => {
      const res = await send('POST', '/api/v1/content/post', {
        title: `T ${slug}`,
        slug,
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: tricky }] }],
        ...extra,
      });
      expect(res.status, await res.clone().text()).toBe(201);
      return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
    };
    const ids = [
      await make('rt-members', { title: 'Edge ]]> Title', status: 'published', visibility: 'members', excerpt: 'bad\u0001char' }),
      await make('rt-pending', { status: 'pending' }),
      await make('rt-private', { status: 'private' }),
      await make('rt-scheduled', { status: 'scheduled', publishedAt: '2030-01-01T00:00:00.000Z' }),
      await make('rt-archived', { status: 'archived' }),
    ];

    await send('POST', '/api/v1/comments', { postId: ids[0], authorName: 'Spammer', authorEmail: 'spam@example.com', content: 'Buy pills' });
    const allComments = (await (await send('GET', '/api/v1/comments?perPage=200')).json()) as {
      data: { items: Array<{ id: string; content: string }> };
    };
    const spamId = allComments.data.items.find((c) => c.content === 'Buy pills')!.id;
    expect((await send('PATCH', `/api/v1/comments/${spamId}`, { status: 'spam' })).status).toBe(200);

    const xml = await (await send('GET', '/api/v1/tools/export?format=wxr')).text();
    expect(xml).not.toContain('lurker');
    expect(xml).not.toContain('Buy pills');
    expect(xml).not.toContain('spam@example.com');
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    expect(xml).toContain('<wp:meta_key>_mayo_visibility</wp:meta_key>');
    expect(xml).toContain('<wp:status><![CDATA[future]]></wp:status>');

    for (const id of ids) await send('DELETE', `/api/v1/content/post/${id}?force=true`);

    const form = new FormData();
    form.append('file', new Blob([xml], { type: 'application/xml' }), 'export.xml');
    const importRes = await fetch(`${baseUrl}/api/v1/tools/import`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(importRes.status).toBe(200);

    const list = (await (await send('GET', '/api/v1/content/post?status=all&limit=100')).json()) as {
      data: { items: Array<{ slug: string; title: string; status: string; visibility: string; publishedAt: string | null; contentBlocks: unknown; excerpt: string | null }> };
    };
    const bySlug = new Map(list.data.items.map((p) => [p.slug, p]));
    const members = bySlug.get('rt-members');
    expect(members?.visibility).toBe('members');
    expect(members?.title).toBe('Edge ]]> Title');
    expect(members?.excerpt).toBe('badchar');
    expect(bySlug.get('rt-pending')?.status).toBe('pending');
    expect(bySlug.get('rt-private')?.status).toBe('private');
    expect(bySlug.get('rt-scheduled')?.status).toBe('scheduled');
    expect(bySlug.get('rt-scheduled')?.publishedAt).toBe('2030-01-01T00:00:00.000Z');
    expect(bySlug.get('rt-archived')?.status).toBe('archived');
    expect(bySlug.get('rt-pending')?.visibility).toBe('public');

    const blocks = typeof members!.contentBlocks === 'string' ? JSON.parse(members!.contentBlocks) : members!.contentBlocks;
    const text = JSON.stringify(blocks);
    expect(text).toContain(JSON.stringify(tricky).slice(1, -1));
    expect(text).not.toContain('"bold"');
  });

  it('writes the export in parts: posts are read in pages, the parts together equal the whole file (PERF-006)', async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await send('POST', '/api/v1/content/page', {
        title: `Part page ${i}`,
        slug: `part-page-${i}`,
        status: 'published',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: `Body ${i}` }] }],
      });
      expect(r.status).toBe(201);
    }
    const { db } = getDatabase(process.env.DATABASE_PATH as string);
    const parts: string[] = [];
    for await (const part of exportWxrChunks(db, 'http://localhost:4444', { pageSize: 2 })) parts.push(part);
    expect(parts.length).toBeGreaterThan(3);
    const joined = parts.join('');
    expect(joined.match(/<item>/g)?.length).toBe((await exportWxrXml(db, 'http://localhost:4444')).match(/<item>/g)?.length);
    for (let i = 1; i <= 5; i++) expect(joined.split(`Part page ${i}`).length - 1).toBe(1);
    expect(joined.startsWith('<?xml')).toBe(true);
    expect(joined.trimEnd().endsWith('</rss>')).toBe(true);
  });
  it('writes the JSON export in parts: same data as one string, posts read a page at a time (PERF-006)', async () => {
    for (let i = 1; i <= 5; i++) {
      const r = await send('POST', '/api/v1/content/post', {
        title: `Json part ${i}`,
        slug: `json-part-${i}`,
        status: 'published',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: `Body ${i}` }] }],
      });
      expect(r.status).toBe(201);
    }
    const { db } = getDatabase(process.env.DATABASE_PATH as string);
    const parts: string[] = [];
    for await (const part of exportJsonChunks(db, { pageSize: 2 })) parts.push(part);
    expect(parts.length).toBeGreaterThan(3);
    const parsed = JSON.parse(parts.join('')) as {
      success: boolean;
      data: { format: string; posts: Array<{ slug: string; postPasswordHash?: unknown }>; terms: unknown[]; settings: unknown[] };
    };
    expect(parsed.success).toBe(true);
    expect(parsed.data.format).toBe('mayo-export-v1');
    for (let i = 1; i <= 5; i++) expect(parsed.data.posts.filter((p) => p.slug === `json-part-${i}`)).toHaveLength(1);
    expect(parsed.data.posts.some((p) => 'postPasswordHash' in p)).toBe(false);

    // The route sends the same document.
    const res = await send('GET', '/api/v1/tools/export');
    expect(res.status).toBe(200);
    const viaRoute = (await res.json()) as { data: { posts: unknown[] } };
    expect(viaRoute.data.posts).toHaveLength(parsed.data.posts.length);
  });
});
