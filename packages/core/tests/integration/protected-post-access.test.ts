import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getComments } from '../../src/server/theme-api.js';

// Members-only and password posts: no reader, API, copy, preview, list or import may give their text to someone who
// may not read them, and a reader with the right password can read and comment.
describe('members-only and password posts keep their text with those who may read it', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const MEMBERS_TEXT = 'MEMBERSONLYBODYTEXT';
  const PASSWORD_TEXT = 'PASSWORDBODYTEXT';
  let membersId = '';
  let passwordId = '';

  const call = async (who: string, method: string, path: string, body?: unknown, extraCookie = '') => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: [cookies[who] ?? '', extraCookie].filter(Boolean).join('; '), Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const text = (t: string) => [{ type: 'paragraph', content: [{ type: 'text', text: t }] }];
  const make = async (slug: string, visibility: string, body: string, extra: Record<string, unknown> = {}) => {
    const res = await call('owner', 'POST', '/api/v1/content/post', { title: `Title ${slug}`, slug, status: 'published', visibility, contentBlocks: text(body), ...extra });
    expect(res.status).toBe(201);
    return (JSON.parse(res.text) as { data: { post: { id: string } } }).data.post.id;
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-protected-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Protected', adminUsername: 'owner', adminEmail: 'owner@prot.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@prot.test', 'Password123');
    for (const [name, role] of [['sub', 'subscriber'], ['contrib', 'contributor'], ['editor', 'editor']] as const) {
      expect((await call('owner', 'POST', '/api/v1/users', { username: name, email: `${name}@prot.test`, displayName: name, password: 'Password123!', roleId: role })).status).toBe(201);
      await login(name, `${name}@prot.test`, 'Password123!');
    }
    membersId = await make('members-post', 'members', MEMBERS_TEXT);
    passwordId = await make('password-post', 'password', PASSWORD_TEXT, { password: 'letmein1' });
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a copy is for the people who may change the post: a contributor cannot copy the owner\'s posts, an editor can', async () => {
    for (const id of [membersId, passwordId]) {
      expect((await call('contrib', 'POST', `/api/v1/content/post/${id}/duplicate`)).status).toBe(403);
      expect((await call('sub', 'POST', `/api/v1/content/post/${id}/duplicate`)).status).toBe(403);
    }
    expect((await call('editor', 'POST', `/api/v1/content/post/${passwordId}/duplicate`)).status).toBe(201);
    expect((await call('owner', 'POST', `/api/v1/content/post/${passwordId}/duplicate`)).status).toBe(201);
  });

  it('the editor preview of a post shows its text only to those who may read the post', async () => {
    for (const who of ['sub', 'contrib']) {
      const res = await call(who, 'GET', `/api/v1/design/preview/post?id=${passwordId}`);
      expect(res.status).toBe(200);
      expect(res.text, who).not.toContain(PASSWORD_TEXT);
    }
    const own = await call('editor', 'GET', `/api/v1/design/preview/post?id=${passwordId}`);
    expect(own.text).toContain(PASSWORD_TEXT);
  });

  it('saving a post gives back no password hash', async () => {
    const res = await call('owner', 'PATCH', `/api/v1/content/post/${passwordId}`, { title: 'Title password-post', password: 'another1x' });
    expect(res.status).toBe(200);
    expect(res.text).not.toMatch(/postPasswordHash|post_password_hash|argon2/i);
    expect(res.text).toContain(PASSWORD_TEXT);
  });

  it('the sitemap and the feed do not list members-only or password posts', async () => {
    const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    const feed = await (await fetch(`${baseUrl}/feed.xml`)).text();
    for (const out of [sitemap, feed]) {
      expect(out).not.toContain('members-post');
      expect(out).not.toContain('password-post');
    }
  });

  it('both APIs give no text of a protected post to a visitor, a subscriber or a contributor', async () => {
    for (const who of ['', 'sub', 'contrib']) {
      for (const path of ['/wp-json/wp/v2/posts?per_page=100', `/api/v1/content/post/${membersId}`, `/api/v1/content/post/${passwordId}`, '/api/v1/content/post?limit=100']) {
        const res = await call(who, 'GET', path);
        // A signed-in member may read a members-only post on the own API; nobody reads it without signing in, and the compatibility API gives none.
        if (!who || path.startsWith('/wp-json')) expect(res.text, `${who || 'visitor'} ${path}`).not.toContain(MEMBERS_TEXT);
        expect(res.text, `${who || 'visitor'} ${path}`).not.toContain(PASSWORD_TEXT);
        expect(res.text).not.toMatch(/postPasswordHash|post_password_hash|argon2/i);
      }
    }
  });

  it('a reader with the right password can comment, and sees the comments; others cannot do either', async () => {
    const comment = { postId: passwordId, authorName: 'Reader', authorEmail: 'reader@prot.test', content: 'A kind remark.' };
    expect((await call('', 'POST', '/api/v1/comments', comment)).status).toBe(404);
    const unlock = await call('', 'POST', `/api/v1/content/post/${passwordId}/unlock`, { password: 'another1x' });
    expect(unlock.status).toBe(200);
    const unlockCookie = (unlock.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await call('', 'POST', '/api/v1/comments', comment, unlockCookie)).status).toBe(201);
    const list = JSON.parse((await call('owner', 'GET', '/api/v1/comments')).text) as { data: { items: Array<{ id: string; postId: string }> } };
    const mine = list.data.items.find((c) => c.postId === passwordId)!;
    expect((await call('owner', 'PATCH', `/api/v1/comments/${mine.id}`, { status: 'approved' })).status).toBe(200);
    // What a theme shows under the post follows the post.
    expect(await getComments(passwordId)).toEqual([]);
    expect(await getComments(passwordId, { cookie: 'unrelated=1' })).toEqual([]);
    expect(await getComments(passwordId, { cookie: unlockCookie })).toHaveLength(1);
    expect(await getComments(membersId, { cookie: unlockCookie })).toEqual([]);
  });

  it('an imported post that had a password stays protected', async () => {
    const wxr = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<item><title>Imported guarded</title><link>https://old.example/guarded/</link><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>imported-guarded</wp:post_name><wp:post_password><![CDATA[oldpass1]]></wp:post_password><content:encoded><![CDATA[<p>IMPORTEDPRIVATETEXT</p>]]></content:encoded></item>
</channel></rss>`;
    const form = new FormData();
    form.append('file', new Blob([wxr], { type: 'text/xml' }), 'site.xml');
    const res = await fetch(`${baseUrl}/api/v1/tools/import`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookies.owner ?? '' }, body: form });
    expect(res.status).toBeLessThan(300);
    // The import runs in the background: wait for the post.
    let found: { id: string; visibility: string } | undefined;
    for (let i = 0; i < 50 && !found; i++) {
      const items = (JSON.parse((await call('owner', 'GET', '/api/v1/content/post?limit=100')).text) as { data: { items: Array<{ id: string; slug: string; visibility: string }> } }).data.items;
      found = items.find((p) => p.slug === 'imported-guarded');
      if (!found) await new Promise((r) => setTimeout(r, 200));
    }
    expect(found?.visibility).toBe('password');
    for (const who of ['', 'sub']) {
      expect((await call(who, 'GET', '/wp-json/wp/v2/posts?per_page=100')).text).not.toContain('IMPORTEDPRIVATETEXT');
      expect((await call(who, 'GET', `/api/v1/content/post/${found!.id}`)).text).not.toContain('IMPORTEDPRIVATETEXT');
    }
    expect((await call('', 'POST', `/api/v1/content/post/${found!.id}/unlock`, { password: 'oldpass1' })).status).toBe(200);
  });
});
