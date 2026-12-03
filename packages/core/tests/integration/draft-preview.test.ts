import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { createPreviewToken, PREVIEW_TTL_MS, verifyPreviewToken } from '../../src/server/services/content/preview-service.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('C16: signed draft preview links', () => {
  let tempBaseDir: string;
  let dbPath: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const json = (path: string, body: unknown, method = 'POST') =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: baseUrl },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-preview-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(
      (
        await json('/api/v1/setup/install', {
          siteTitle: 'Preview Site',
          tagline: 't',
          adminUsername: 'admin',
          adminEmail: 'admin@example.com',
          adminPassword: 'SuperSecret123!',
          databaseType: 'sqlite',
          branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
        })
      ).status
    ).toBe(200);
    const login = await json('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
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

  it('shows a draft only through a valid signed link, uncached and noindex', async () => {
    const created = await json('/api/v1/content/post', {
      title: 'Secret Draft Launch',
      slug: 'secret-draft-launch',
      status: 'draft',
    });
    expect(created.status).toBe(201);
    const postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;

    // Not visible publicly.
    expect((await fetch(`${baseUrl}/post/secret-draft-launch`)).status).toBe(404);

    const link = await json(`/api/v1/content/post/${postId}/preview-link`, {});
    expect(link.status).toBe(200);
    const url = ((await link.json()) as { data: { url: string } }).data.url;
    const page = await fetch(`${baseUrl}${url}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('x-mayo-preview')).toBe('1');
    expect(page.headers.get('cache-control')).toContain('no-store');
    expect(page.headers.get('x-robots-tag')).toContain('noindex');
    expect(await page.text()).toContain('Secret Draft Launch');

    // Tampered or missing tokens are rejected.
    const tampered = await fetch(`${baseUrl}${url.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))}`);
    expect(tampered.status).toBe(404);
    expect((await fetch(`${baseUrl}/__preview`)).status).toBe(404);

    // Anonymous users can't mint links.
    const anon = await fetch(`${baseUrl}/api/v1/content/post/${postId}/preview-link`, { method: 'POST' });
    expect(anon.status).toBe(401);
  });

  it('expires links after one hour', async () => {
    const { db } = getDatabase(dbPath);
    const token = await createPreviewToken(db, 'some-id', 1_000);
    expect(await verifyPreviewToken(db, token, 1_000 + 1)).toBe('some-id');
    expect(await verifyPreviewToken(db, token, 1_000 + PREVIEW_TTL_MS + 1)).toBeNull();
  });
});
