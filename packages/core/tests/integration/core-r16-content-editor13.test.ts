import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 16 content/editor13: moderator comment edit, moderator reply as the
// signed-in account, content-list rows carrying featured image + SEO fields.
describe('core r16 content/editor13', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  type Item = Record<string, unknown>;
  type Json = {
    data: {
      items: Item[]; total?: number; post: { id: string }; id?: string;
      status?: string; authorName?: string; authorEmail?: string; content?: string;
      parentId?: string | null; postId?: string; user?: { displayName: string; email: string };
    } & Item;
  };
  const json = async (res: Response) => (await res.json()) as Json;

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r16-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'R16', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const makePost = async (body: Record<string, unknown>) =>
    (await json(await send('POST', '/api/v1/content/post', body))).data.post.id as string;
  const comment = async (postId: string, authorName: string, content: string) => {
    const res = await send('POST', '/api/v1/comments', {
      postId, authorName, authorEmail: `${authorName.toLowerCase()}@example.com`, content,
    }, false);
    expect(res.status).toBe(201);
    return (await json(res)).data.id as string;
  };
  const comments = async () =>
    (await json(await send('GET', '/api/v1/comments?perPage=100'))).data.items;

  it('moderator edits a comment without changing its status; bad edits are refused', async () => {
    const postId = await makePost({ title: 'Edit Target', slug: 'edit-target', status: 'published' });
    const id = await comment(postId, 'Ada', 'origianl typo here');

    expect((await send('PATCH', `/api/v1/comments/${id}`, { content: 'fixed text' }, false)).status).toBe(401);
    expect((await send('PATCH', `/api/v1/comments/${id}`, {})).status).toBe(400);
    expect((await send('PATCH', `/api/v1/comments/${id}`, { content: 'x' })).status).toBe(400);
    expect((await send('PATCH', `/api/v1/comments/${id}`, { authorEmail: 'not-an-email' })).status).toBe(400);
    expect((await send('PATCH', '/api/v1/comments/missing-id', { content: 'fixed text' })).status).toBe(404);

    const res = await send('PATCH', `/api/v1/comments/${id}`, {
      content: 'original typo fixed', authorName: 'Ada Lovelace',
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data).toMatchObject({
      id, status: 'pending', authorName: 'Ada Lovelace',
      authorEmail: 'ada@example.com', content: 'original typo fixed',
    });
    const row = (await comments()).find((c) => c.id === id);
    expect(row).toMatchObject({ status: 'pending', authorName: 'Ada Lovelace', content: 'original typo fixed' });

    // Status and words can change in one call, as before for status alone.
    const both = await send('PATCH', `/api/v1/comments/${id}`, { status: 'approved', content: 'approved and edited' });
    expect(both.status).toBe(200);
    expect((await json(both)).data).toMatchObject({ status: 'approved', content: 'approved and edited' });
  });

  it('moderator replies as their own account; a pending parent is approved with the reply', async () => {
    const postId = await makePost({ title: 'Reply Target', slug: 'reply-target', status: 'published' });
    const parent = await comment(postId, 'Ben', 'how does this work?');
    const me = (await json(await send('GET', '/api/v1/auth/me'))).data.user!;

    expect((await send('POST', `/api/v1/comments/${parent}/reply`, { content: 'like this' }, false)).status).toBe(401);
    expect((await send('POST', `/api/v1/comments/${parent}/reply`, { content: 'x' })).status).toBe(400);
    expect((await send('POST', '/api/v1/comments/missing-id/reply', { content: 'like this' })).status).toBe(404);

    // A spoofed author in the body is ignored: the reply is the account's.
    const res = await send('POST', `/api/v1/comments/${parent}/reply`, {
      content: 'Like this, Ben.', authorName: 'Forged', authorEmail: 'forged@example.com',
    });
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.data).toMatchObject({
      parentId: parent, postId, status: 'approved',
      authorName: me.displayName, authorEmail: me.email, content: 'Like this, Ben.',
    });
    const rows = await comments();
    expect(rows.find((c) => c.id === parent)?.status).toBe('approved');
    expect(rows.find((c) => c.id === body.data.id)?.authorName).toBe(me.displayName);

    const spam = await comment(postId, 'Spammy', 'buy things');
    expect((await send('PATCH', `/api/v1/comments/${spam}`, { status: 'spam' })).status).toBe(200);
    expect((await send('POST', `/api/v1/comments/${spam}/reply`, { content: 'no thanks' })).status).toBe(400);
  });

  it('content list rows carry featured image and SEO fields, blanked when locked', async () => {
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'hero.png');
    const upload = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form,
    });
    expect(upload.status).toBe(201);
    const mediaId = (await json(upload)).data.id as string;
    expect(mediaId).toBeTruthy();

    const openId = await makePost({
      title: 'Seo Open', slug: 'seo-open', status: 'published', featuredImageId: mediaId,
      seoTitle: 'Open SEO title', seoDescription: 'Open SEO description', ogImage: 'https://example.com/og.png',
    });
    const lockedId = await makePost({
      title: 'Seo Locked', slug: 'seo-locked', status: 'published', visibility: 'members',
      featuredImageId: mediaId, seoTitle: 'Locked SEO title',
      seoDescription: 'Locked SEO description', ogImage: 'https://example.com/locked.png',
    });

    const anon = (await json(await send('GET', '/api/v1/content/post?search=Seo&limit=100', undefined, false))).data.items;
    expect(anon.find((i) => i.id === openId)).toMatchObject({
      featuredImageId: mediaId, seoTitle: 'Open SEO title',
      seoDescription: 'Open SEO description', ogImage: 'https://example.com/og.png',
    });
    expect(anon.find((i) => i.id === lockedId)).toMatchObject({
      featuredImageId: null, seoTitle: null, seoDescription: null, ogImage: null,
    });

    const admin = (await json(await send('GET', '/api/v1/content/post?search=Seo&limit=100'))).data.items;
    expect(admin.find((i) => i.id === lockedId)).toMatchObject({
      featuredImageId: mediaId, seoTitle: 'Locked SEO title',
    });
  });
});
