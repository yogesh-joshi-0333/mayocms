import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { getPost, getShownFields } from '../../src/server/theme-api.js';

describe('custom fields as visitors see them', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let mediaId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = async <T>(res: Response) => {
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return ((await res.json()) as { data: T }).data;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-shown-fields-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Fields', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    await data(await send('PATCH', '/api/v1/settings', { dateFormat: 'D MMMM YYYY', timezone: 'America/New_York' }));

    const form = new FormData();
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#3b82f6' } }).png().toBuffer();
    form.set('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'plan.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    mediaId = JSON.stringify(await up.json()).match(/"id":"([^"]+)"/)![1]!;

    const { items } = await data<{ items: Array<{ id: string; slug: string }> }>(await send('GET', '/api/v1/schema/post-types'));
    const type = items.find((t) => t.slug === 'post')!.id;
    const fields: Array<[string, string, string, string[]?]> = [
      ['built_on', 'Built on', 'date'], ['client', 'Client', 'text'], ['notes', 'Notes', 'textarea'], ['open', 'Open to visitors', 'boolean'], ['plan', 'Plan', 'media'], ['cover', 'Cover', 'image'],
      ['plants', 'Plants', 'repeater', ['name', 'count']], ['see_also', 'See also', 'relation', ['post']], ['raw', 'Raw', 'json'], ['empty', 'Empty', 'text'], ['styles', 'Styles', 'multiselect', ['Modern', 'Wild']],
    ];
    for (const [i, [fieldKey, fieldLabel, fieldType, options]] of fields.entries()) {
      await data(await send('POST', `/api/v1/schema/post-types/${type}/fields`, { fieldKey, fieldLabel, fieldType, options, sortOrder: i }));
    }
    const other = await data<{ post: { id: string } }>(await send('POST', '/api/v1/content/post', { title: 'Roses & herbs', slug: 'roses', status: 'published' }));
    await data(
      await send('POST', '/api/v1/content/post', {
        title: 'Garden', slug: 'garden', status: 'published',
        customFields: {
          client: '<b>Ann</b>', built_on: '2026-03-04', notes: 'One\nTwo', open: true, plan: mediaId, cover: '/uploads/x.webp',
          plants: [{ name: 'Rose', count: '3' }, { name: '', count: '' }], see_also: [other.post.id], raw: { a: 1 }, styles: ['Modern', 'Wild'],
        },
      })
    );
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('gives every filled-in field its label and a readable, escaped value, in the set order', async () => {
    const shown = await getShownFields((await getPost('post', 'garden'))!);
    expect(shown.map((f) => f.label)).toEqual(['Built on', 'Client', 'Notes', 'Open to visitors', 'Plan', 'Cover', 'Plants', 'See also', 'Styles']);
    const html = Object.fromEntries(shown.map((f) => [f.key, f.html]));
    expect(html).toMatchObject({
      built_on: '4 March 2026', // the day itself, whatever the site's time zone
      client: '&lt;b&gt;Ann&lt;/b&gt;',
      notes: 'One<br>Two',
      open: 'Yes',
      cover: '<img src="/uploads/x.webp" alt="Cover" loading="lazy">',
      see_also: '<a href="/post/roses">Roses &amp; herbs</a>',
      styles: 'Modern, Wild',
    });
    expect(html.plan).toMatch(/^<img src="[^"]*\/uploads\/[^"]+" alt="Plan"/);
    expect(html.plants).toBe('<table><thead><tr><th scope="col">name</th><th scope="col">count</th></tr></thead><tbody><tr><td>Rose</td><td>3</td></tr></tbody></table>');
  });

  it('shows nothing of a locked post', async () => {
    const post = (await getPost('post', 'garden'))!;
    expect(await getShownFields({ ...post, locked: true })).toEqual([]);
  });
});
