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

describe('B6: block validation, Columns/Button blocks, and post OG image (G4)', () => {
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
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-b6-'));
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
        siteTitle: 'Editor Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb', logoUrl: '/uploads/logo.png' },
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

  it('rejects unknown block types and wrong attribute types', async () => {
    const unknownBlock = await send('POST', '/api/v1/content/post', {
      title: 'Bad Block',
      contentBlocks: [{ type: 'unknownWidget', attrs: {} }],
    });
    expect(unknownBlock.status).toBe(400);

    const badColumns = await send('POST', '/api/v1/content/post', {
      title: 'Bad Columns',
      contentBlocks: [{ type: 'columns', attrs: { columns: 'two', items: ['a', 'b'] } }],
    });
    expect(badColumns.status).toBe(400);

    const badButton = await send('POST', '/api/v1/content/post', {
      title: 'Bad Button',
      contentBlocks: [{ type: 'button', attrs: { label: 123, url: 'https://example.com' } }],
    });
    expect(badButton.status).toBe(400);
  });

  it('renders Columns and Button blocks in public HTML and prefers post ogImage over logo', async () => {
    const res = await send('POST', '/api/v1/content/post', {
      title: 'Rich Layout Post',
      slug: 'rich-layout',
      status: 'published',
      ogImage: '/uploads/social-share.webp',
      contentBlocks: [
        { type: 'columns', attrs: { columns: 2, items: ['Left column text', 'Right column text'] } },
        { type: 'button', attrs: { label: 'Read Docs', url: '/docs', style: 'primary' } },
      ],
    });
    expect(res.status).toBe(201);

    const html = await (await fetch(`${baseUrl}/post/rich-layout`)).text();
    expect(html).toContain('Left column text');
    expect(html).toContain('Right column text');
    expect(html).toContain('Read Docs');
    expect(html).toContain('href="/docs"');
    expect(html).toContain('/uploads/social-share.webp');
  });

  it('Table block: rejects bad tables, round-trips through the REST API and renders on the site, WP API and export', async () => {
    const badSpan = await send('POST', '/api/v1/content/post', {
      title: 'Bad Table',
      contentBlocks: [
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 99 }, content: [{ type: 'paragraph' }] }] }] },
      ],
    });
    expect(badSpan.status).toBe(400);

    const cell = (type: string, text: string) => ({
      type,
      attrs: { colspan: 1, rowspan: 1, colwidth: null },
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
    });
    const contentBlocks = [
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', 'Plan'), cell('tableHeader', 'Cost')] },
          { type: 'tableRow', content: [cell('tableCell', 'Pro'), cell('tableCell', '<script>alert(1)</script>')] },
        ],
      },
    ];
    const created = await send('POST', '/api/v1/content/post', { title: 'Table Post', slug: 'table-post', status: 'published', contentBlocks });
    expect(created.status).toBe(201);
    const { data } = (await created.json()) as { data: { post: { id: string } } };

    const fetched = (await (await send('GET', `/api/v1/content/post/${data.post.id}`)).json()) as {
      data: { post: { contentBlocks: unknown } };
    };
    expect(fetched.data.post.contentBlocks).toEqual(contentBlocks);

    const html = await (await fetch(`${baseUrl}/post/table-post`)).text();
    expect(html).toMatch(/<div class="ap-table-wrap" role="region" aria-label="Table 1: Plan, Cost" tabindex="0"[^>]*>/);
    expect(html).toContain('<thead><tr><th scope="col">Plan</th><th scope="col">Cost</th></tr></thead>');
    expect(html).toContain('<td>&lt;script&gt;alert(1)&lt;/script&gt;</td>');
    expect(html).not.toContain('<script>alert(1)</script>');

    const wp = (await (await fetch(`${baseUrl}/wp-json/wp/v2/posts?slug=table-post`)).json()) as Array<{ content: { rendered: string } }>;
    expect(wp[0]?.content.rendered).toContain('<th scope="col">Plan</th>');
    expect(wp[0]?.content.rendered).toContain('&lt;script&gt;');

    const wxr = await (await send('GET', '/api/v1/tools/export?format=wxr')).text();
    expect(wxr).toContain('<th scope="col">Plan</th>');
  });
});
