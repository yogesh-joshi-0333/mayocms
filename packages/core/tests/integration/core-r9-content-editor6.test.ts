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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

const WXR = `<?xml version="1.0"?><rss xmlns:wp="http://wordpress.org/export/1.2/"><channel>
<link>https://old.example/</link><wp:base_blog_url>https://old.example</wp:base_blog_url>
<item><title>Pic post</title><link>https://old.example/pic-post/</link><wp:post_id>10</wp:post_id><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_name>pic-post</wp:post_name>
<content:encoded><![CDATA[<p><img src="https://old.example/wp-content/uploads/a.jpg" alt="A"></p><p><img src="https://old.example/wp-content/uploads/a.jpg" alt="A again"></p><p><img src="https://other.example/x.jpg" alt="X"></p><p><a href="https://old.example/wp-content/uploads/doc.pdf">doc</a></p>]]></content:encoded>
<wp:postmeta><wp:meta_key>_thumbnail_id</wp:meta_key><wp:meta_value>21</wp:meta_value></wp:postmeta></item>
<item><title>a</title><wp:post_id>20</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/a.jpg</wp:attachment_url></item>
<item><title>thumb</title><wp:post_id>21</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/thumb.jpg</wp:attachment_url></item>
<item><title>orphan</title><wp:post_id>22</wp:post_id><wp:post_type>attachment</wp:post_type><wp:attachment_url>https://old.example/wp-content/uploads/orphan.jpg</wp:attachment_url></item>
</channel></rss>`;

describe('core R9 content/editor6', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const mails: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r9-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => { mails.push(m); return { sent: true }; });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R9', adminUsername: 'admin', adminEmail: 'a@r9.test', adminPassword: 'Password123' }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@r9.test', password: 'Password123' }, false);
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('WP-v2 term single/update/delete with validation, children and orderby', async () => {
    const parent = await (await send('POST', '/wp-json/wp/v2/categories', { name: 'Parent', slug: 'parent' })).json() as { id: number };
    expect(parent.id).toBeGreaterThan(0);
    const child = await (await send('POST', '/wp-json/wp/v2/categories', { name: 'Child', slug: 'child', parent: parent.id })).json() as { id: number; parent: number };
    expect(child.parent).toBe(parent.id);

    const one = await send('GET', `/wp-json/wp/v2/categories/${child.id}`, undefined, false);
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({ id: child.id, name: 'Child', slug: 'child', parent: parent.id, count: 0 });

    // Slug clash and cycle are refused, nothing changes.
    expect((await send('POST', `/wp-json/wp/v2/categories/${child.id}`, { slug: 'parent' })).status).toBe(400);
    expect((await send('POST', `/wp-json/wp/v2/categories/${parent.id}`, { parent: child.id })).status).toBe(400);
    expect((await send('POST', `/wp-json/wp/v2/categories/${child.id}`, { name: '  ' })).status).toBe(400);

    const renamed = await send('PATCH', `/wp-json/wp/v2/categories/${child.id}`, { name: 'Renamed', description: 'About' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: 'Renamed', description: 'About', slug: 'child' });

    const ordered = await (await send('GET', '/wp-json/wp/v2/categories?orderby=name&order=desc&per_page=100', undefined, false)).json() as Array<{ name: string }>;
    const names = ordered.map((t) => t.name);
    expect(names.indexOf('Renamed')).toBeLessThan(names.indexOf('Parent'));
    expect((await send('GET', '/wp-json/wp/v2/categories?orderby=bogus', undefined, false)).status).toBe(400);

    // Anonymous update/delete refused; delete without force refused (WP shape).
    expect((await send('POST', `/wp-json/wp/v2/categories/${child.id}`, { name: 'Nope' }, false)).status).toBeGreaterThanOrEqual(401);
    expect((await send('DELETE', `/wp-json/wp/v2/categories/${parent.id}`)).status).toBe(400);
    const gone = await send('DELETE', `/wp-json/wp/v2/categories/${parent.id}?force=true`);
    expect(gone.status).toBe(200);
    expect(await gone.json()).toMatchObject({ deleted: true, previous: { id: parent.id, slug: 'parent' } });
    // Child survives at top level.
    const childAfter = await (await send('GET', `/wp-json/wp/v2/categories/${child.id}`, undefined, false)).json() as { parent: number };
    expect(childAfter.parent).toBe(0);
    expect((await send('GET', `/wp-json/wp/v2/categories/${parent.id}`, undefined, false)).status).toBe(404);
  });

  it('WP-v2 posts honour orderby/order and refuse junk', async () => {
    for (const title of ['Banana', 'Apple']) {
      expect((await send('POST', '/wp-json/wp/v2/posts', { title, status: 'publish' })).status).toBe(201);
    }
    const asc = await (await send('GET', '/wp-json/wp/v2/posts?orderby=title&order=asc&per_page=100', undefined, false)).json() as Array<{ title: { rendered: string } }>;
    const titles = asc.map((p) => p.title.rendered);
    expect(titles.indexOf('Apple')).toBeLessThan(titles.indexOf('Banana'));
    expect((await send('GET', '/wp-json/wp/v2/posts?orderby=menu_order', undefined, false)).status).toBe(400);
    expect((await send('GET', '/wp-json/wp/v2/posts?order=sideways', undefined, false)).status).toBe(400);
  });

  it('WXR preview counts attachments and pictures it would copy, writing nothing', async () => {
    const form = new FormData();
    form.append('file', new Blob([WXR], { type: 'text/xml' }), 'site.xml');
    form.append('preview', 'true');
    form.append('pictures', 'true');
    const res = await fetch(`${baseUrl}/api/v1/tools/import`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    const data = ((await res.json()) as { data: Record<string, unknown> }).data;
    // 3 attachments in file; pictures to copy: a.jpg (once, though used twice) + thumb.jpg
    // (featured) + doc.pdf link + orphan.jpg (unreferenced attachments are swept into the
    // media library too) = 4. The other.example image is not copied. A real import copies
    // the same 4: the copier dedupes by address, so the sweep adds only the orphan.
    expect(data).toMatchObject({ preview: true, attachments: 3, pictures: 4 });
    const posts = ((await (await send('GET', '/api/v1/content/post?limit=100')).json()) as { data: { items: Array<{ slug: string }> } }).data.items;
    expect(posts.some((p) => p.slug === 'pic-post')).toBe(false);
  });

  it('WP-v2 media single/update/delete follows core trash rules', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#345' } }).png().toBuffer();
    const up = await fetch(`${baseUrl}/wp-json/wp/v2/media`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie, 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="r9.png"' },
      body: new Uint8Array(png),
    });
    expect(up.status).toBe(201);
    const mediaId = ((await up.json()) as { id: number }).id;
    expect(mediaId).toBeGreaterThan(0);

    const one = await send('GET', `/wp-json/wp/v2/media/${mediaId}`);
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({ id: mediaId, alt_text: '' });
    // Not shown on a public post, so a visitor does not get it.
    expect((await send('GET', `/wp-json/wp/v2/media/${mediaId}`, undefined, false)).status).toBe(404);

    const upd = await send('POST', `/wp-json/wp/v2/media/${mediaId}`, { alt_text: 'A square', title: 'Square', caption: 'Cap', description: 'Desc' });
    expect(upd.status).toBe(200);
    expect(await upd.json()).toMatchObject({ alt_text: 'A square', title: { rendered: 'Square' }, caption: { rendered: 'Cap' }, description: { rendered: 'Desc' } });
    expect((await send('POST', `/wp-json/wp/v2/media/${mediaId}`, { alt_text: 'x'.repeat(1001) })).status).toBe(400);

    // No force: trash (bytes kept, WP shape says deleted with previous). Force on a live file: refused, trash first.
    expect((await send('DELETE', `/wp-json/wp/v2/media/${mediaId}?force=true`)).status).toBe(409);
    const trashed = await send('DELETE', `/wp-json/wp/v2/media/${mediaId}`);
    expect(trashed.status).toBe(200);
    expect(await trashed.json()).toMatchObject({ deleted: true, previous: { id: mediaId } });
    expect((await send('GET', `/wp-json/wp/v2/media/${mediaId}`)).status).toBe(404);
    const purged = await send('DELETE', `/wp-json/wp/v2/media/${mediaId}?force=true`);
    expect(purged.status).toBe(200);
    expect((await send('DELETE', `/wp-json/wp/v2/media/${mediaId}?force=true`)).status).toBe(404);
  });

  it('assignment emails the assignee once, not on self-assign or unchanged re-save', async () => {
    const made = await send('POST', '/api/v1/users', { username: 'editor2', email: 'ed@r9.test', displayName: 'Ed Two', password: 'Password123', roleId: 'editor' });
    expect([200, 201]).toContain(made.status);
    const users = ((await (await send('GET', '/api/v1/users?limit=100')).json()) as { data: { items: Array<{ id: string; username: string }> } }).data.items;
    const ed = users.find((u) => u.username === 'editor2')!;
    const admin = users.find((u) => u.username === 'admin')!;
    const post = await send('POST', '/api/v1/content/post', { title: 'Assign me', slug: 'assign-me', status: 'draft', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] });
    const postId = ((await post.json()) as { data: { post: { id: string } } }).data.post.id;

    mails.length = 0;
    const first = await send('PUT', `/api/v1/content/post/${postId}/assignment`, { assigneeId: ed.id, note: 'Please review', dueAt: '2027-01-10T10:00:00.000Z' });
    expect(first.status).toBe(200);
    expect(((await first.json()) as { data: { notification: string } }).data.notification).toBe('queued');
    await viWait(() => mails.length === 1);
    expect(mails[0]!.to).toBe('ed@r9.test');
    expect(mails[0]!.subject).toContain('Assign me');
    expect(mails[0]!.text).toContain('Please review');

    const again = await send('PUT', `/api/v1/content/post/${postId}/assignment`, { assigneeId: ed.id, note: 'Please review', dueAt: '2027-01-10T10:00:00.000Z' });
    expect(((await again.json()) as { data: { notification: string } }).data.notification).toBe('skipped-unchanged');

    const self = await send('PUT', `/api/v1/content/post/${postId}/assignment`, { assigneeId: admin.id });
    expect(((await self.json()) as { data: { notification: string } }).data.notification).toBe('skipped-self');
    await new Promise((r) => setTimeout(r, 50));
    expect(mails).toHaveLength(1);
  });
});

async function viWait(check: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(check()).toBe(true);
}
