import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createRateLimiter, parseTrustProxy, resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';

async function listen(app: express.Express): Promise<{ server: Server; url: string }> {
  const server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('B5/B6: trust proxy + shared rate limiter', () => {
  it('parses TRUST_PROXY values safely (off by default)', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });

  it('limits per client and returns 429 with Retry-After', async () => {
    const app = express();
    app.post('/x', createRateLimiter({ name: 't1', max: 2, windowMs: 60_000 }), (_q, r) => void r.json({ ok: true }));
    const { server, url } = await listen(app);
    try {
      expect((await fetch(`${url}/x`, { method: 'POST' })).status).toBe(200);
      expect((await fetch(`${url}/x`, { method: 'POST' })).status).toBe(200);
      const blocked = await fetch(`${url}/x`, { method: 'POST' });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    } finally {
      server.close();
    }
  });

  it('keys on X-Forwarded-For only when trust proxy is enabled', async () => {
    const build = (trust: boolean | number) => {
      const app = express();
      app.set('trust proxy', trust);
      app.post('/x', createRateLimiter({ name: `t-${String(trust)}`, max: 1, windowMs: 60_000 }), (_q, r) => void r.json({ ok: true }));
      return app;
    };
    const post = (url: string, ip: string) =>
      fetch(`${url}/x`, { method: 'POST', headers: { 'X-Forwarded-For': ip } }).then((r) => r.status);

    // Behind a proxy (trusted): two visitors have separate budgets.
    const proxied = await listen(build(1));
    try {
      expect(await post(proxied.url, '203.0.113.1')).toBe(200);
      expect(await post(proxied.url, '203.0.113.2')).toBe(200);
      expect(await post(proxied.url, '203.0.113.1')).toBe(429);
    } finally {
      proxied.server.close();
    }

    // Not trusted (default): a spoofed header can't buy a fresh budget.
    const direct = await listen(build(false));
    try {
      expect(await post(direct.url, '203.0.113.1')).toBe(200);
      expect(await post(direct.url, '203.0.113.9')).toBe(429);
    } finally {
      direct.server.close();
    }
  });
});

describe('B6: public search endpoint is rate limited in the real app', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-ratelimit-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    ({ server, url: baseUrl } = await listen(app));
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Rate Limit Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      }),
    });
    expect(install.status).toBe(200);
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

  it('B7: caches normal pages but bypasses the cache for unknown query params', async () => {
    const first = await fetch(`${baseUrl}/`);
    const second = await fetch(`${baseUrl}/`);
    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(second.headers.get('x-cache')).toBe('HIT');
    const junk = await fetch(`${baseUrl}/?x=${Date.now()}`);
    expect(junk.status).toBe(200);
    expect(junk.headers.get('x-cache')).toBeNull();
  });

  it('returns 429 after SEARCH_RATE_LIMIT_MAX (60) requests per minute', async () => {
    let last = 0;
    for (let i = 0; i < 61; i++) {
      last = (await fetch(`${baseUrl}/api/v1/search?q=hello`)).status;
    }
    expect(last).toBe(429);
  });
});
