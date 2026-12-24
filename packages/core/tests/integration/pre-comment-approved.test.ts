import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getApprovedCommentsForPost } from '../../src/server/services/content/public-content-service.js';

// TASKS R4b: the pre_comment_approved filter lets a plugin (spam filter) set a new comment's status before it is
// saved: pending, approved or spam. The context never carries the commenter's email or IP address.

describe('pre_comment_approved filter', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, withCookie = true) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(withCookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-pre-comment-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'C', adminUsername: 'admin', adminEmail: 'a@c.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@c.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a plugin marks comments as spam or approves them; bad answers keep the default', async () => {
    const perms = ['hooks:pre_comment_approved'];
    const code = `module.exports = { register(ctx) {
      ctx.filters.on('pre_comment_approved', (status, c) => {
        const seen = JSON.stringify(c);
        if (seen.includes('@') || seen.includes('127.0.0.1')) return 'approved';
        if (c.content.includes('casino')) return 'spam';
        if (c.content.includes('trusted')) return 'approved';
        if (c.content.includes('weird')) return 'trash';
        return status;
      });
    } };`;
    const zip = new AdmZip();
    zip.addFile('guard/plugin.json', Buffer.from(JSON.stringify({ slug: 'guard', name: 'guard', version: '1.0.0', entry: 'index.cjs', permissions: perms })));
    zip.addFile('guard/index.cjs', Buffer.from(code));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'guard.zip');
    expect((await fetch(`${base}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: base, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/guard/toggle', { grantedPermissions: perms })).status).toBe(200);

    const { post } = ((await (await send('POST', '/api/v1/content/post', { title: 'P', slug: 'p-c', status: 'published', contentBlocks: [] })).json()) as { data: { post: { id: string } } }).data;
    const comment = async (content: string) => {
      const res = await send('POST', '/api/v1/comments', { postId: post.id, authorName: 'Ann', authorEmail: 'ann@x.test', content }, false);
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { id: string; status: string; message: string } }).data;
    };

    const spam = await comment('Cheap casino chips here');
    // The sender is not told: it reads like any comment waiting for approval.
    expect(spam.status).toBe('pending');
    expect(spam.message).toMatch(/awaiting moderation/i);
    const trusted = await comment('A trusted reader says hello');
    expect(trusted.status).toBe('approved');
    const weird = await comment('Something weird returned');
    expect(weird.status).toBe('pending');
    const plain = await comment('Just a normal comment');
    expect(plain.status).toBe('pending');

    const list = ((await (await send('GET', '/api/v1/comments?status=all')).json()) as { data: { items: { id: string; status: string }[] } }).data.items;
    const statusOf = (id: string) => list.find((c) => c.id === id)?.status;
    expect(statusOf(spam.id)).toBe('spam');
    expect(statusOf(trusted.id)).toBe('approved');
    expect(statusOf(weird.id)).toBe('pending');
    expect(statusOf(plain.id)).toBe('pending');

    // Moderation is on, yet the approved one is on the page at once; the spam one never is.
    const shown = (await getApprovedCommentsForPost(post.id)).map((c) => c.content);
    expect(shown).toEqual(['A trusted reader says hello']);
  });
});
