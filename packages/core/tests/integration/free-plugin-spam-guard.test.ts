import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// The free Spam Guard plugin (free-plugins/mayo-spam-guard), installed from a ZIP of its folder as a site owner
// would. It sets a new comment's status through the pre_comment_approved filter (TASKS R4b).
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-spam-guard');
const SLUG = 'mayo-spam-guard';

describe('free plugin: Spam Guard', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let postId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, withCookie = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(withCookie && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const settings = async (values: Record<string, unknown>) => {
    const res = await send('PUT', `/api/v1/plugins/${SLUG}/settings`, values);
    expect(res.status, await res.clone().text()).toBe(200);
  };
  /** Posts a comment (as a visitor unless signed in) and returns the status Mayo saved. */
  const statusOf = async (content: string, authorName = 'Ann', signedIn = false) => {
    resetRateLimiters();
    const res = await send('POST', '/api/v1/comments', { postId, authorName, authorEmail: 'ann@reader.test', content }, signedIn);
    expect(res.status, await res.clone().text()).toBe(201);
    const { id } = ((await res.json()) as { data: { id: string } }).data;
    const list = ((await (await send('GET', '/api/v1/comments?status=all')).json()) as { data: { items: { id: string; status: string }[] } }).data.items;
    return list.find((c) => c.id === id)?.status;
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-spam-guard-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Blog', adminUsername: 'admin', adminEmail: 'admin@blog.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@blog.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    for (const f of readdirSync(PLUGIN_DIR)) zip.addFile(`${SLUG}/${f}`, readFileSync(join(PLUGIN_DIR, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${SLUG}.zip`);
    const upload = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: permissions });
    expect(toggle.status, await toggle.clone().text()).toBe(200);

    const created = await send('POST', '/api/v1/content/post', { title: 'Hello', slug: 'hello', status: 'published', contentBlocks: [] });
    postId = ((await created.json()) as { data: { post: { id: string } } }).data.post.id;
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('with its defaults: links in the name are spam, more than 2 links wait, plain comments keep Mayo\'s status', async () => {
    expect(await statusOf('Nice post, thank you!')).toBe('pending');
    expect(await statusOf('Nice post', 'Cheap pills www.pills.example')).toBe('spam');
    expect(await statusOf('Nice post', 'Bob https://bob.example')).toBe('spam');
    expect(await statusOf('See https://a.example and http://b.example')).toBe('pending');
    expect(await statusOf('See https://a.example, http://b.example and www.c.example')).toBe('pending');

    // Moderation off: a plain comment is approved at once, one with too many links still waits.
    expect((await send('PATCH', '/api/v1/settings', { commentModeration: false })).status).toBe(200);
    expect(await statusOf('Nice post, thank you!')).toBe('approved');
    expect(await statusOf('Two links https://a.example http://b.example are fine')).toBe('approved');
    expect(await statusOf('See https://a.example, http://b.example and www.c.example')).toBe('pending');
  });

  it('uses the owner\'s word lists (whole words, any case), the link limit and trusts signed-in users', async () => {
    await settings({ spam_words: 'casino\nCrypto Bonus, Ｖｉａｇｒａ', hold_words: 'refund', max_links: 0, links_spam: true });
    expect(await statusOf('Best CASINO in town')).toBe('spam');
    expect(await statusOf('Get your crypto   bonus today')).toBe('spam');
    expect(await statusOf('cheap viagra')).toBe('spam');
    expect(await statusOf('Nice post', 'Casino King')).toBe('spam');
    // Whole words only: "occasional" holds "casino"-like letters but is not the word.
    expect(await statusOf('An occasional reader')).toBe('approved');
    expect(await statusOf('I want a refund!')).toBe('pending');
    // No links allowed, and too many links go to spam now.
    expect(await statusOf('Read https://a.example')).toBe('spam');

    // Signed-in users are not checked by default; with trust_members off they are.
    expect(await statusOf('Best casino in town', 'admin', true)).toBe('approved');
    await settings({ trust_members: false });
    expect(await statusOf('Best casino in town', 'admin', true)).toBe('spam');

    // Turning off the name check lets a web address in the name through.
    await settings({ name_links: false, max_links: 5 });
    expect(await statusOf('Nice post', 'Bob https://bob.example')).toBe('approved');
  });
});
