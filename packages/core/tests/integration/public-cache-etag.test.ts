import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { etagMatches, etagOfHtml } from '../../src/server/http/etag.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 121/122: public pages carry an ETag and answer 304 to If-None-Match;
// a signed-in visitor never gets the public cache headers.
describe('public page cache ETag (121/122)', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-etag-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await fetch(`${base}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ siteTitle: 'E', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }),
    });
    expect(install.status).toBeLessThan(300);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('etag helpers match strong, weak and star forms', () => {
    const etag = etagOfHtml('<p>hi</p>');
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(etagOfHtml('<p>hi</p>')).toBe(etag);
    expect(etagMatches(etag, etag)).toBe(true);
    expect(etagMatches(`W/${etag}`, etag)).toBe(true);
    expect(etagMatches('*', etag)).toBe(true);
    expect(etagMatches('"other"', etag)).toBe(false);
    expect(etagMatches(undefined, etag)).toBe(false);
  });

  it('anonymous home page: ETag + public cache headers, then 304 on revalidation', async () => {
    const first = await fetch(`${base}/`);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toContain('public');
    expect(first.headers.get('cache-control')).toContain('s-maxage=600');
    // A browser obeys stale-while-revalidate too and would show the page from before a change.
    expect(first.headers.get('cache-control')).not.toContain('stale-while-revalidate');
    // Task 122: the first render is the copy a shared cache stores, so it
    // must carry the purge tags too, not only later cache hits.
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(first.headers.get('cache-tag')).toContain('home');
    expect(first.headers.get('cache-tag')).toContain('path:/');
    await first.text();

    // Second visit is a cache hit and carries the ETag.
    const hit = await fetch(`${base}/`);
    expect(hit.status).toBe(200);
    expect(hit.headers.get('x-cache')).toBe('HIT');
    expect(hit.headers.get('cache-tag')).toContain('home');
    const etag = hit.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    await hit.text();

    const again = await fetch(`${base}/`, { headers: { 'If-None-Match': etag! } });
    expect(again.status).toBe(304);
    // A 304 refreshes the stored copy's headers, so it needs the tags too.
    expect(again.headers.get('cache-tag')).toContain('home');
    expect(again.headers.get('cache-tag')).toContain('path:/');
    expect(await again.text()).toBe('');

    const stale = await fetch(`${base}/`, { headers: { 'If-None-Match': '"stale"' } });
    expect(stale.status).toBe(200);
    await stale.text();
  });

  it('signed-in and post-unlock visitors: private, no-store, never the public copy', async () => {
    const login = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ email: 'admin@example.com', password: 'Password123!' }),
    });
    expect(login.status).toBeLessThan(300);
    const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    expect(cookie).not.toBe('');
    await login.text();

    for (const headers of [{ Cookie: cookie }, { Cookie: 'mayo_pw_locked-post=unlocked' }]) {
      const res = await fetch(`${base}/`, { headers });
      expect(res.status).toBe(200);
      // Not merely "no public header": a shared cache must be told outright
      // never to keep this visitor's copy (task 121).
      expect(res.headers.get('cache-control')).toContain('private');
      expect(res.headers.get('cache-control')).toContain('no-store');
      expect(res.headers.get('cache-control')).not.toContain('public');
      expect(res.headers.get('cache-control')).not.toContain('s-maxage');
      expect(res.headers.get('x-cache')).not.toBe('HIT');
      // Private copies are never tagged for shared-cache purge/storage.
      expect(res.headers.get('cache-tag')).toBeNull();
      await res.text();
    }
  });
});
