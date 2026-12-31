import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { auditLog, webhookDeliveries, webhooks } from '../../src/server/db/schema.js';
import { execAll, execGet, execRun } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { createWebhook, deliverWebhookJob, WEBHOOK_MAX_ATTEMPTS } from '../../src/server/services/webhooks/webhook-service.js';
import { setAssistantFetchForTests } from '../../src/server/services/ai/assistant.js';
import { getPublishedPosts } from '../../src/server/services/content/public-content-service.js';

// example.com must look public whatever DNS this machine has (same as webhooks.test.ts).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

// Owner-approved defaults (2026-12-29): embeds click-to-load ON (global + per
// post/page override), webhook auto-disable after 10 consecutive failures with
// an admin notice (5/10/20/never), AI monthly budget cap OFF by default (warn
// 80%, stop 100% when set), SVG sanitized-only upload, deleted post = 404.
describe('owner settings defaults', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, secret: process.env.MAYO_SECRET_KEY };

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: Record<string, unknown>; error?: { code?: string; message?: string } } = {};
    try { json = JSON.parse(text) as typeof json; } catch { /* html */ }
    return { status: res.status, text, json, headers: res.headers };
  };
  const patchSettings = (body: Record<string, unknown>) => send('PATCH', '/api/v1/settings', body);
  const db = () => getDatabase(join(site, 'data', 'mayo.db')).db;

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-owner-settings-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'test-secret-key-0123456789-abcdefghij-xyz';
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Owner', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123!' });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(() => {
    setAssistantFetchForTests(undefined);
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.secret]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('settings default to embeds ON, webhook 10, AI budget OFF; invalid values are refused', async () => {
    const got = await send('GET', '/api/v1/settings');
    expect(got.json.data).toMatchObject({ embedsClickToLoad: true, webhookAutoDisableAfter: 10, aiMonthlyBudgetTokens: 0 });
    expect((await patchSettings({ webhookAutoDisableAfter: 7 })).status).toBe(422);
    expect((await patchSettings({ aiMonthlyBudgetTokens: -1 })).status).toBe(422);
    expect((await patchSettings({ embedsClickToLoad: 'yes' })).status).toBe(422);
  });

  it('embed block renders click-to-load by default, per-post override and global off win', async () => {
    const blocks = [{ type: 'embed', attrs: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Video' } }];
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Embed post', slug: 'embed-post', status: 'published', contentBlocks: blocks,
    });
    expect(created.status).toBe(201);
    const id = String((created.json.data as { post: { id: string } }).post.id);
    expect((created.json.data as { post: unknown }).post).toMatchObject({ embedsClickToLoad: null });

    let page = await send('GET', '/post/embed-post');
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-mayo-embed="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(page.text).not.toContain('<iframe');
    // The click handler ships only on pages with a placeholder (zero-JS contract).
    expect(page.text).toContain('/__mayo/parts.js');
    // frame-src keeps 'self' (the Customise preview frames this same site) plus
    // only the allow-listed embed providers — nothing else may be framed.
    const frameSrc = (page.headers.get('content-security-policy') ?? '')
      .split(';').map((d) => d.trim()).find((d) => d.startsWith('frame-src '));
    expect(frameSrc).toBe(
      "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com " +
      'https://www.google.com https://www.openstreetmap.org https://open.spotify.com'
    );

    // Per-post override: load straight away on this post only.
    const updated = await send('PATCH', `/api/v1/content/post/${id}`, { embedsClickToLoad: false });
    expect(updated.status).toBe(200);
    expect((updated.json.data as { post: unknown }).post).toMatchObject({ embedsClickToLoad: false });
    publicRouteCache.invalidateAll();
    page = await send('GET', '/post/embed-post');
    expect(page.text).toContain('<iframe');
    expect(page.text).toContain('sandbox=');
    expect(page.text).not.toContain('/__mayo/parts.js');

    // Back to inherit, global off: iframe. Global on again: placeholder.
    await send('PATCH', `/api/v1/content/post/${id}`, { embedsClickToLoad: null });
    await patchSettings({ embedsClickToLoad: false });
    publicRouteCache.invalidateAll();
    page = await send('GET', '/post/embed-post');
    expect(page.text).toContain('<iframe');
    // List DTOs (home/archive) resolve the same global + override, not just single posts.
    expect((await getPublishedPosts('post')).find((p) => p.slug === 'embed-post')?.embedsClickToLoad).toBe(false);
    await patchSettings({ embedsClickToLoad: true });
    publicRouteCache.invalidateAll();
    page = await send('GET', '/post/embed-post');
    expect(page.text).not.toContain('<iframe');
  });

  it('a deleted (trashed, then purged) post answers 404, not 410', async () => {
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Gone soon', slug: 'gone-soon', status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }],
    });
    const id = String((created.json.data as { post: { id: string } }).post.id);
    expect((await send('GET', '/post/gone-soon')).status).toBe(200);
    await send('PATCH', `/api/v1/content/post/${id}`, { status: 'trash' });
    publicRouteCache.invalidateAll();
    expect((await send('GET', '/post/gone-soon')).status).toBe(404);
    const del = await send('DELETE', `/api/v1/content/post/${id}?permanent=true`);
    expect([200, 204]).toContain(del.status);
    publicRouteCache.invalidateAll();
    const gone = await send('GET', '/post/gone-soon');
    expect(gone.status).toBe(404);
    // Task 119 acceptance: the missing page is not for search engines' indexes.
    expect(gone.headers.get('x-robots-tag')).toContain('noindex');
  });

  /** Seeds `exhausted` used-up failures plus one delivery on its last attempt, then fails it. */
  async function failWebhook(name: string, exhausted: number): Promise<string> {
    const { webhook } = await createWebhook(db(), { name, url: 'https://example.com/hook', events: ['save_post'] });
    const base = Date.now();
    for (let i = 0; i < exhausted; i++) {
      await execRun(db().insert(webhookDeliveries).values({
        id: randomUUID(), webhookId: webhook.id, event: 'save_post', payloadJson: '{}',
        status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS,
        createdAt: new Date(base - (exhausted - i) * 1000).toISOString(),
      }));
    }
    const lastId = randomUUID();
    await execRun(db().insert(webhookDeliveries).values({
      id: lastId, webhookId: webhook.id, event: 'save_post', payloadJson: '{}',
      status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS - 1,
      createdAt: new Date(base).toISOString(),
    }));
    await expect(deliverWebhookJob(db(), lastId, {
      fetchFn: async () => new Response('no', { status: 500 }),
    })).rejects.toThrow(/500/);
    const row = await execGet(db().select().from(webhooks).where(eq(webhooks.id, webhook.id)));
    expect(row).toBeDefined();
    return webhook.id;
  }
  const isActive = async (id: string) =>
    (await execGet(db().select().from(webhooks).where(eq(webhooks.id, id))))!.isActive;

  it('webhook auto-disables after 10 consecutive failures by default, with admin notice + audit', async () => {
    await patchSettings({ webhookAutoDisableAfter: 10 });
    const nine = await failWebhook('nine', 8); // 9 exhausted in a row: still on
    expect(await isActive(nine)).toBe(true);
    const ten = await failWebhook('ten', 9); // 10 in a row: turned off
    expect(await isActive(ten)).toBe(false);

    const notices = await send('GET', '/api/v1/plugins/notices');
    const items = (notices.json.data as { items: Array<{ text: string }> }).items;
    expect(items.some((n) => /webhook/i.test(n.text) && /turned off/i.test(n.text))).toBe(true);
    const audit = await execAll(db().select().from(auditLog).where(eq(auditLog.action, 'webhook.auto_disabled')));
    expect(audit.some((a) => a.targetId === ten)).toBe(true);
  });

  it('webhook auto-disable honours 5 and never (0)', async () => {
    await patchSettings({ webhookAutoDisableAfter: 5 });
    const five = await failWebhook('five', 4);
    expect(await isActive(five)).toBe(false);
    await patchSettings({ webhookAutoDisableAfter: 0 });
    const never = await failWebhook('never', 25);
    expect(await isActive(never)).toBe(true);
    await patchSettings({ webhookAutoDisableAfter: 10 });
  });

  it('SVG upload is accepted sanitized-only and served sandboxed', async () => {
    const dirty = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" onload="alert(1)">' +
      '<script>alert(2)</script><rect width="24" height="24" fill="#00f"/></svg>'
    );
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(dirty)], { type: 'image/svg+xml' }), 'logo.svg');
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    const body = (await res.json()) as { data?: { url: string; mimeType: string; width: number | null } };
    expect(res.status).toBe(201);
    expect(body.data).toMatchObject({ mimeType: 'image/svg+xml', width: 24 });
    expect(body.data!.url).toMatch(/\.svg$/);
    const served = await fetch(`${baseUrl}${body.data!.url}`);
    const text = await served.text();
    expect(text).toContain('<rect');
    expect(text.toLowerCase()).not.toContain('<script');
    expect(text.toLowerCase()).not.toContain('onload');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-security-policy')).toContain('sandbox');

    // An SVG hiding under a raster name is still refused.
    const form2 = new FormData();
    form2.append('file', new Blob([new Uint8Array(dirty)], { type: 'image/png' }), 'logo.png');
    const res2 = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form2 });
    expect(res2.status).toBe(415);
  });

  it('AI budget: off by default, warns at 80% and stops at 100% when set', async () => {
    await send('PUT', '/api/v1/ai/assistant/settings', { provider: 'openai', model: 'test-model', baseUrl: 'https://provider.example/v1' });
    const replies: Array<Record<string, unknown>> = [];
    setAssistantFetchForTests(async () => {
      const next = replies.shift();
      if (!next) throw new Error('no reply left');
      return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const chat = () => send('POST', '/api/v1/ai/assistant/chat', { messages: [{ role: 'user', content: 'hi' }] });
    const answer = (tokens: number) => ({
      choices: [{ message: { role: 'assistant', content: 'hello' } }],
      usage: { prompt_tokens: tokens - 10, completion_tokens: 10, total_tokens: tokens },
    });

    // Cap off: usage is tracked but never blocks or warns.
    await patchSettings({ aiMonthlyBudgetTokens: 0 });
    replies.push(answer(500));
    let res = await chat();
    expect(res.status).toBe(200);

    // Cap 1000, already used 500 this month: next 300 crosses 80% (warn, still answers).
    await patchSettings({ aiMonthlyBudgetTokens: 1000 });
    replies.push(answer(300));
    res = await chat();
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ aiBudget: { capTokens: 1000, usedTokens: 800, warning: true, exhausted: false } });

    // Next 200 reaches 100%: that answer completes, the following call is stopped before the provider.
    replies.push(answer(200));
    res = await chat();
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ aiBudget: { usedTokens: 1000, exhausted: true } });
    res = await chat();
    expect(res.status).toBe(429);
    expect(res.json.error?.code).toBe('AI_BUDGET_EXCEEDED');

    const settings = await send('GET', '/api/v1/ai/assistant/settings');
    expect(settings.json.data).toMatchObject({ budget: { capTokens: 1000, usedTokens: 1000, exhausted: true } });
    await patchSettings({ aiMonthlyBudgetTokens: 0 });
  });
});
