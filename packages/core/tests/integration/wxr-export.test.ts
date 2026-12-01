import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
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
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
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
});
