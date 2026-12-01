import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';

async function waitForSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  eventName: string,
  timeoutMs = 30_000
): Promise<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(100, deadline - Date.now());
    const result = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), remaining)
      ),
    ]);
    if (result.done || !result.value) break;
    buffer += decoder.decode(result.value, { stream: true });
    const marker = `event: ${eventName}`;
    const idx = buffer.indexOf(marker);
    if (idx !== -1) {
      const endIdx = buffer.indexOf('\n\n', idx);
      if (endIdx !== -1) {
        return buffer.slice(idx, endIdx);
      }
    }
  }
  throw new Error(`Timed out waiting for SSE event '${eventName}'. Buffer:\n${buffer}`);
}

describe('Astro theme live reload in development', () => {
  const prev = {
    site: process.env.MAYO_SITE_DIR,
    db: process.env.DATABASE_PATH,
    env: process.env.NODE_ENV,
  };

  describe('NODE_ENV=development', () => {
    let tempBaseDir: string;
    let server: Server;
    let baseUrl: string;
    let adminCookie = '';
    let stopLiveReload: (() => void) | undefined;

    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(adminCookie ? { Cookie: adminCookie } : {}) },
        body: JSON.stringify(body),
      });

    beforeAll(async () => {
      process.env.NODE_ENV = 'development';
      tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-astro-live-'));
      mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
      symlinkSync(
        PACKAGE_DIR,
        join(tempBaseDir, 'node_modules', 'mayocms'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      process.env.MAYO_SITE_DIR = tempBaseDir;
      process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
      resetRateLimiters();
      const app = await createApp({ logger: pino({ level: 'silent' }) });
      stopLiveReload = app.locals.stopThemeLiveReload as (() => void) | undefined;
      server = app.listen(0);
      await new Promise<void>((r) => server.once('listening', () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      await post('/api/v1/setup/install', {
        siteTitle: 'Live Dev',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      });
      const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
      adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      const zipBuf = await (
        await fetch(`${baseUrl}/api/v1/themes/starter.zip?kind=astro&slug=live-astro`, {
          headers: { Cookie: adminCookie },
        })
      ).arrayBuffer();

      const form = new FormData();
      form.append('file', new Blob([zipBuf], { type: 'application/zip' }), 'live-astro.zip');
      const up = await fetch(`${baseUrl}/api/v1/themes/upload`, {
        method: 'POST',
        headers: { Origin: baseUrl, Cookie: adminCookie },
        body: form,
      });
      expect(up.status).toBe(201);
      expect((await post('/api/v1/themes/live-astro/activate', {})).status).toBe(200);
    }, 180_000);

    afterAll(async () => {
      stopLiveReload?.();
      if (baseUrl) await post('/api/v1/themes/default/activate', {});
      server?.close();
      closeDatabase();
      if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
      else process.env.MAYO_SITE_DIR = prev.site;
      if (prev.db === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prev.db;
      if (prev.env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev.env;
      rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it('injects live.js, emits reload on valid edit, and emits build-error on syntax error', async () => {
      const initialHtml = await (await fetch(`${baseUrl}/`)).text();
      expect(initialHtml).toContain('/__mayo/live.js');

      const liveJsRes = await fetch(`${baseUrl}/__mayo/live.js`);
      expect(liveJsRes.status).toBe(200);

      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/__mayo/live`, { signal: sseAbort.signal });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();

      try {
        const indexTemplatePath = join(tempBaseDir, 'themes', 'live-astro', 'templates', 'index.astro');
        const original = readFileSync(indexTemplatePath, 'utf8');

        writeFileSync(
          indexTemplatePath,
          original.replace('<section class="hero">', '<section class="hero"><p>LIVE_RELOAD_OK</p>'),
          'utf8'
        );

        await waitForSseEvent(reader, 'reload', 30_000);
        const updatedHtml = await (await fetch(`${baseUrl}/`)).text();
        expect(updatedHtml).toContain('LIVE_RELOAD_OK');

        writeFileSync(indexTemplatePath, '<div>{</div>', 'utf8');
        await waitForSseEvent(reader, 'build-error', 30_000);
        const fallbackHtml = await (await fetch(`${baseUrl}/`)).text();
        expect(fallbackHtml).toContain('LIVE_RELOAD_OK');
      } finally {
        sseAbort.abort();
      }
    }, 180_000);
  });

  describe('NODE_ENV=production', () => {
    let tempBaseDir: string;
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
      process.env.NODE_ENV = 'production';
      tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-astro-prod-'));
      process.env.MAYO_SITE_DIR = tempBaseDir;
      process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
      resetRateLimiters();
      const app = await createApp({ logger: pino({ level: 'silent' }) });
      server = app.listen(0);
      await new Promise<void>((r) => server.once('listening', () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      await fetch(`${baseUrl}/api/v1/setup/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({
          siteTitle: 'Prod Site',
          tagline: 't',
          adminUsername: 'admin',
          adminEmail: 'admin@example.com',
          adminPassword: 'SuperSecret123!',
          databaseType: 'sqlite',
          branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
        }),
      });
    });

    afterAll(() => {
      server?.close();
      closeDatabase();
      if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
      else process.env.MAYO_SITE_DIR = prev.site;
      if (prev.db === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prev.db;
      if (prev.env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev.env;
      rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it('does not expose /__mayo/live or inject /__mayo/live.js', async () => {
      const sseRes = await fetch(`${baseUrl}/__mayo/live`);
      expect(sseRes.status).toBe(404);
      const html = await (await fetch(`${baseUrl}/`)).text();
      expect(html).not.toContain('/__mayo/live.js');
    });
  });
});
