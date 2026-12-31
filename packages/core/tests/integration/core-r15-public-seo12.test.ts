import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 15 public/SEO: API catalog discovery, microformats on the default theme.
describe('r15 public seo12', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r15-seo-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'R15 Site', adminUsername: 'admin', adminEmail: 'a@r15.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date(Date.now() - 86_400_000).toISOString();
    await execRun(
      db.insert(posts).values({
        id: 'hello-r15',
        postTypeSlug: 'post',
        title: 'Hello readers',
        slug: 'hello-r15',
        contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'Body words here.' }] }]),
        status: 'published' as const,
        authorId: admin!.id,
        excerpt: 'A short hello',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    );
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves the API catalog as a linkset and links it from the API description', async () => {
    const res = await fetch(`${baseUrl}/.well-known/api-catalog`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/linkset+json');
    expect(res.headers.get('cache-control')).toContain('max-age=3600');
    const doc = (await res.json()) as { linkset: Array<Record<string, Array<{ href: string }> | string>> };
    const entry = doc.linkset[0]!;
    expect(String(entry.anchor)).toMatch(/\/api\/v1$/);
    expect((entry['service-desc'] as Array<{ href: string }>)[0]!.href).toMatch(/\/api\/v1\/openapi\.json$/);
    expect((entry['service-doc'] as Array<{ href: string }>)[0]!.href).toMatch(/\/api\/docs$/);

    const openapi = await fetch(`${baseUrl}/api/v1/openapi.json`);
    expect(openapi.headers.get('link')).toContain('/.well-known/api-catalog>; rel="api-catalog"');
    const docs = await fetch(`${baseUrl}/api/docs`);
    expect(docs.headers.get('link')).toContain('/.well-known/api-catalog>; rel="api-catalog"');
  });

  it('marks the default-theme post up as a microformats h-entry', async () => {
    const res = await fetch(`${baseUrl}/post/hello-r15`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('h-entry');
    expect(html).toContain('p-name');
    expect(html).toContain('dt-published');
    expect(html).toContain('p-author h-card');
    expect(html).toContain('e-content');
    expect(html).toContain('Body words here.');
    // The page language carries its writing direction.
    expect(html).toMatch(/<html lang="[^"]+" dir="ltr"[\s>]/);
  });

  it('marks home-page post cards up as h-entry summaries', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('h-entry');
    expect(html).toContain('u-url');
    expect(html).toContain('p-summary');
    expect(html).toContain('Hello readers');
  });
});
