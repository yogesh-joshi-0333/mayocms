import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 5 & Phase 6: Astro SSR Rendering, Route Cache, Plugins & Form Builder', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-ssr-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'SSR Showcase',
        tagline: 'Zero JS Publishing',
        adminUsername: 'admin',
        adminEmail: 'admin@ssr.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@ssr.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('discovers form-builder plugin, creates form, embeds in published post, renders Astro SSR with cache & handles submissions', async () => {
    // 1. Verify plugin discovery
    const pluginsRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: { Cookie: adminCookie },
    });
    expect(pluginsRes.status).toBe(200);
    const pluginsBody = (await pluginsRes.json()) as {
      data: { items: Array<{ slug: string; isActive: boolean }> };
    };
    const fbPlugin = pluginsBody.data.items.find((p) => p.slug === 'form-builder');
    expect(fbPlugin).toBeDefined();
    expect(fbPlugin?.isActive).toBe(true);

    // 2. Create a custom form (alongside seeded 'contact-us' form)
    const formRes = await fetch(`${baseUrl}/api/v1/forms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Lead Capture',
        slug: 'lead-capture',
        fields: [
          { key: 'name', label: 'Name', type: 'text', required: true },
          { key: 'email', label: 'Email', type: 'email', required: true },
        ],
        successMessage: 'Thanks for reaching out!',
      }),
    });
    expect(formRes.status).toBe(201);
    const formId = ((await formRes.json()) as { data: { form: { id: string } } }).data.form.id;

    // 3. Create a published post containing Hero, Heading, Paragraph, Callout, and Form blocks
    const postRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Launch Announcement',
        slug: 'launch-announcement',
        excerpt: 'Introducing our new platform.',
        status: 'published',
        contentBlocks: [
          {
            type: 'hero',
            attrs: { title: 'Big Launch', subtitle: 'Zero JS SSR', ctaLabel: 'Docs', ctaUrl: '/' },
          },
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Why It Matters' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Blazing fast HTML delivery.' }],
          },
          {
            type: 'callout',
            attrs: { variant: 'info', title: 'Tip' },
            content: [{ type: 'text', text: 'Cached in memory.' }],
          },
          {
            type: 'form',
            attrs: { formSlug: 'lead-capture' },
          },
        ],
      }),
    });
    expect(postRes.status).toBe(201);

    // 4. Fetch public Astro SSR page (Cache MISS -> Cache HIT)
    const ssrRes1 = await fetch(`${baseUrl}/post/launch-announcement`);
    expect(ssrRes1.status).toBe(200);
    expect(ssrRes1.headers.get('x-cache')).toBe('MISS');
    const html = await ssrRes1.text();
    expect(html).toContain('Launch Announcement');
    expect(html).toContain('Big Launch');
    // CSP is script-src 'self': inline executable scripts are silently blocked (forms stop working).
    expect(html).not.toMatch(/<script(?![^>]*(\bsrc=|application\/ld\+json))[^>]*>/);
    expect(html).toMatch(/<script[^>]*src="\/_astro\/[^"]+\.js"/);
    expect(ssrRes1.headers.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
    expect(html).toContain('Why It Matters');
    expect(html).toContain('Blazing fast HTML delivery.');
    expect(html).toContain('data-ap-form="lead-capture"');
    expect(html).toContain('name="_hp"');
    expect(html).toContain('application/ld+json');
    expect(html).toContain('og:title');

    const ssrRes2 = await fetch(`${baseUrl}/post/launch-announcement`);
    expect(ssrRes2.status).toBe(200);
    expect(ssrRes2.headers.get('x-cache')).toBe('HIT');
    const cachedHtml = await ssrRes2.text();
    expect(cachedHtml.toLowerCase()).toContain('<!doctype html>');
    expect(cachedHtml).toContain('Launch Announcement');

    // 5. Submit valid form & verify afterFormSubmit hook fires
    let hookFired = false;
    pluginEngine.hooks.on('afterFormSubmit', () => {
      hookFired = true;
    });

    const submitRes = await fetch(`${baseUrl}/api/v1/forms/lead-capture/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Alice', email: 'alice@example.com', _hp: '' }),
    });
    expect(submitRes.status).toBe(200);
    expect(hookFired).toBe(true);

    // 6. Honeypot bot submission is silently dropped
    const spamRes = await fetch(`${baseUrl}/api/v1/forms/lead-capture/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bot', email: 'bot@spam.test', _hp: 'http://spam.link' }),
    });
    expect(spamRes.status).toBe(200);

    const subsRes = await fetch(`${baseUrl}/api/v1/forms/${formId}/submissions`, {
      headers: { Cookie: adminCookie },
    });
    const subsBody = (await subsRes.json()) as {
      data: { items: Array<{ data: { email: string } }> };
    };
    expect(subsBody.data.items).toHaveLength(1);
    expect(subsBody.data.items[0]?.data.email).toBe('alice@example.com');
  });
});
