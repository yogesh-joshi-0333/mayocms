import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Scan B10: with both MAYO_SITE_DIR and UPLOADS_DIR set, uploads went to <site>/uploads
// while /uploads was served from UPLOADS_DIR, so every new image was a broken link.
describe('B10: UPLOADS_DIR is used for writing and serving uploads', () => {
  let siteDir: string;
  let uploadsDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = {
    site: process.env.MAYO_SITE_DIR,
    db: process.env.DATABASE_PATH,
    uploads: process.env.UPLOADS_DIR,
  };

  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-b10-site-'));
    uploadsDir = mkdtempSync(join(tmpdir(), 'mayo-b10-uploads-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.UPLOADS_DIR = uploadsDir;
    closeDatabase();
    loadEnvConfig(true);
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const json = { 'Content-Type': 'application/json', Origin: baseUrl };
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        siteTitle: 'Uploads Dir',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    restore('MAYO_SITE_DIR', prev.site);
    restore('DATABASE_PATH', prev.db);
    restore('UPLOADS_DIR', prev.uploads);
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(uploadsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('stores an uploaded image in UPLOADS_DIR and serves it from /uploads', async () => {
    const png = await sharp({
      create: { width: 40, height: 40, channels: 3, background: { r: 200, g: 50, b: 50 } },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'dot.png');
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
    expect(res.status).toBe(201);
    const { url } = ((await res.json()) as { data: { url: string } }).data;
    const rel = url.replace(/^\/uploads\//, '').split('/');
    expect(rel.length).toBeGreaterThan(1);

    expect(existsSync(join(uploadsDir, ...rel))).toBe(true);
    expect(existsSync(join(siteDir, 'uploads', ...rel))).toBe(false);
    const served = await fetch(`${baseUrl}${url}`);
    expect(served.status).toBe(200);
  });
});
