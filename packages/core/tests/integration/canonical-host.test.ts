import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 119: one canonical public address. The www twin and plain http 301 to
// SITE_URL; capitals/trailing slash 301 to the lowercase path; other hosts,
// the admin and non-GET requests are left alone.
describe('canonical host and path (task 119)', () => {
  let tempBaseDir: string;
  let server: Server;
  let port: number;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, url: process.env.SITE_URL };

  const raw = (method: string, path: string, host: string) =>
    new Promise<{ status: number; location: string | null; robots: string | null }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers: { Host: host } }, (res) => {
        res.resume();
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            location: (res.headers.location as string | undefined) ?? null,
            robots: (res.headers['x-robots-tag'] as string | undefined) ?? null,
          })
        );
      });
      req.on('error', reject);
      req.end();
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-canonical-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    // Set before the app reads its (cached) configuration, as a live .env would.
    process.env.SITE_URL = 'https://example.com';
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Canonical', tagline: 't', adminUsername: 'admin',
        adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      }),
    });
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['SITE_URL', prev.url]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('301s the www twin and plain http to the canonical address, query kept', async () => {
    const www = await raw('GET', '/about?utm_source=x', 'www.example.com');
    expect(www.status).toBe(301);
    expect(www.location).toBe('https://example.com/about?utm_source=x');

    const http = await raw('GET', '/about', 'example.com');
    expect(http.status).toBe(301);
    expect(http.location).toBe('https://example.com/about');

    const feed = await raw('GET', '/feed.xml', 'www.example.com');
    expect(feed.status).toBe(301);
    expect(feed.location).toBe('https://example.com/feed.xml');
  });

  it('301s capitals and a trailing slash to the lowercase path', async () => {
    // Host hop first (path kept), then the path hop on the canonical host.
    const www = await raw('GET', '/About-Us/', 'www.example.com');
    expect(www.location).toBe('https://example.com/About-Us/');
    // Behind the https terminator the same request is already on the canonical
    // host; here it arrives as http, so use the forwarded-proto loop guard.
    const res = await new Promise<{ status: number; location: string | null }>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method: 'GET', path: '/About-Us/?page=2', headers: { Host: 'example.com', 'X-Forwarded-Proto': 'https' } },
        (r) => { r.resume(); r.on('end', () => resolve({ status: r.statusCode ?? 0, location: (r.headers.location as string | undefined) ?? null })); }
      );
      req.on('error', reject);
      req.end();
    });
    expect(res.status).toBe(301);
    expect(res.location).toBe('/about-us?page=2');
  });

  it('301s public reserved addresses too (search, sign-in, discovery documents)', async () => {
    // Reserved for the redirect manager is not exempt from one canonical
    // host: /search and friends are public pages, not the admin or API.
    for (const [path, location] of [
      ['/search?q=hello', 'https://example.com/search?q=hello'],
      ['/login', 'https://example.com/login'],
      ['/register', 'https://example.com/register'],
      ['/llms.txt', 'https://example.com/llms.txt'],
      ['/opensearch.xml', 'https://example.com/opensearch.xml'],
      ['/manifest.webmanifest', 'https://example.com/manifest.webmanifest'],
      ['/sitemap.xml.gz', 'https://example.com/sitemap.xml.gz'],
      ['/sitemap.txt', 'https://example.com/sitemap.txt'],
      ['/search/feed.xml?q=hello', 'https://example.com/search/feed.xml?q=hello'],
      ['/author/admin.vcf', 'https://example.com/author/admin.vcf'],
      ['/about.md', 'https://example.com/about.md'],
    ] as const) {
      const res = await raw('GET', path, 'www.example.com');
      expect(res.status, path).toBe(301);
      expect(res.location, path).toBe(location);
    }
    // Per-visitor and operator addresses stay exempt, like the admin.
    for (const path of ['/account', '/healthz', '/.well-known/webfinger?resource=acct:a@example.com']) {
      const res = await raw('GET', path, 'www.example.com');
      expect(res.status, path).not.toBe(301);
    }
  });

  it('leaves other hosts, the admin and writes alone; a missing page is a noindex 404', async () => {
    const staging = await raw('GET', '/about', 'staging.example.com');
    expect(staging.status).not.toBe(301);

    const admin = await raw('GET', '/admin', 'www.example.com');
    expect(admin.status).not.toBe(301);

    const post = await raw('POST', '/about', 'www.example.com');
    expect(post.status).not.toBe(301);

    const missing = await raw('GET', '/no-such-page-xyz', 'staging.example.com');
    expect(missing.status).toBe(404);
    expect(missing.robots).toContain('noindex');
  });
});
