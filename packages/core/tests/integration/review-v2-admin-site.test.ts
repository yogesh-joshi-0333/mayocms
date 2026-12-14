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

describe('V2 review: public site & admin security/flows', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-v2-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await post('/api/v1/setup/install', {
      siteTitle: 'V2 Site',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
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

  it('prevents protocol-relative open redirect on /login?next=//evil.com', async () => {
    const evilRes = await fetch(`${baseUrl}/login?next=//evil.com`);
    expect(evilRes.status).toBe(200);
    const evilHtml = await evilRes.text();
    expect(evilHtml).not.toContain('data-next="//evil.com"');
    expect(evilHtml).toContain('data-next="/account"');

    const safeRes = await fetch(`${baseUrl}/login?next=/post/hello`);
    expect(safeRes.status).toBe(200);
    expect(await safeRes.text()).toContain('data-next="/post/hello"');
  });

  it('refuses next= values a browser reads as another site (tab, newline, backslash tricks)', async () => {
    // Browsers drop tab/CR/LF from URLs and read "\" as "/": "/<TAB>/evil.com" is //evil.com.
    for (const next of ['/%09/evil.com', '/%0A/evil.com', '/%0D%0A/evil.com', '/%09%5Cevil.com', '/%5C%5Cevil.com', 'https://evil.com/x', '/%2F/evil.com']) {
      const html = await (await fetch(`${baseUrl}/login?next=${next}`)).text();
      expect(html, next).toContain('data-next="/account"');
    }
    const ok = await (await fetch(`${baseUrl}/login?next=${encodeURIComponent('/shop/cart?step=2#pay')}`)).text();
    expect(ok).toContain('data-next="/shop/cart?step=2#pay"');
  });

  it('escapes </script> inside JSON-LD metadata on public pages', async () => {
    await post('/api/v1/content/post', {
      title: 'JsonLD XSS',
      seoTitle: 'Test </script><script>alert(1)</script>',
      slug: 'jsonld-xss',
      status: 'published',
    });

    const res = await fetch(`${baseUrl}/post/jsonld-xss`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ldMatch?.[1] ?? '').toContain('\\u003c/script>');
    expect(ldMatch?.[1] ?? '').not.toContain('<script>');
  });
});
