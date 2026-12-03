import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';
import { getPost, getPosts, resolveRoute } from '../../src/server/theme-api.js';

const SECRET = 'MEMBERS_ONLY_SECRET_BODY_42';
const FIELD_SECRET = 'MEMBERS_ONLY_FIELD_77';

describe('Astro source themes never hand a members-only body or fields to anonymous visitors', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-members-theme-'));
    mkdirSync(join(tempBaseDir, 'node_modules'), { recursive: true });
    symlinkSync(PACKAGE_DIR, join(tempBaseDir, 'node_modules', 'mayocms'), process.platform === 'win32' ? 'junction' : 'dir');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Members',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const pt = (await (await send('GET', '/api/v1/schema/post-types')).json()) as {
      data: { items: Array<{ id: string; slug: string }> };
    };
    const postTypeId = pt.data.items.find((t) => t.slug === 'post')!.id;
    expect(
      (await send('POST', `/api/v1/schema/post-types/${postTypeId}/fields`, {
        fieldKey: 'perk',
        fieldLabel: 'Perk',
        fieldType: 'text',
      })).status
    ).toBe(201);
    const created = await send('POST', '/api/v1/content/post', {
      title: 'Insider',
      slug: 'insider',
      status: 'published',
      visibility: 'members',
      excerpt: 'Teaser only.',
      customFields: { perk: FIELD_SECRET },
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: SECRET }] }],
    });
    expect(created.status).toBe(201);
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

  it('getPost/getPosts/resolveRoute lock members posts unless the viewer is a member', async () => {
    const anon = await getPost('post', 'insider');
    expect(anon).toMatchObject({ visibility: 'members', locked: true, html: '', fields: {}, excerpt: 'Teaser only.' });
    const listed = (await getPosts({ type: 'post' })).find((p) => p.slug === 'insider');
    expect(listed).toMatchObject({ locked: true, html: '', fields: {} });

    const member = await getPost('post', 'insider', { cookie });
    expect(member?.locked).toBe(false);
    expect(member?.html).toContain(SECRET);
    expect(member?.fields).toMatchObject({ perk: FIELD_SECRET });
    expect((await getPost('post', 'insider', { isMember: true }))?.html).toContain(SECRET);

    const route = await resolveRoute(new URL(`${baseUrl}/post/insider`));
    expect(JSON.stringify(route)).not.toContain(SECRET);
    expect(JSON.stringify(route)).not.toContain(FIELD_SECRET);
    const homeRoute = await resolveRoute(new URL(`${baseUrl}/`));
    expect(JSON.stringify(homeRoute)).not.toContain(SECRET);
    const memberRoute = await resolveRoute(new URL(`${baseUrl}/post/insider`), { cookie });
    expect(JSON.stringify(memberRoute)).toContain(SECRET);
  });

  it('the generated router and the fallback templates lock the page and mark it private', async () => {
    const zip = new AdmZip();
    // Only a dump template: whatever the router passes in ends up in the HTML.
    zip.addFile('theme.json', Buffer.from(JSON.stringify({ name: 'Dump', slug: 'dump', version: '1.0.0', type: 'astro' })));
    zip.addFile(
      'templates/index.astro',
      Buffer.from(`---\nconst { post, posts = [] } = Astro.props;\n---\n<pre>{JSON.stringify({ post, posts })}</pre>\n`)
    );
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'dump.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/themes/dump/activate')).status).toBe(200);

    // /post/insider has no single template -> falls back to index.astro with route.post / posts.
    const anonRes = await fetch(`${baseUrl}/post/insider`, { signal: AbortSignal.timeout(30_000) });
    expect(anonRes.status).toBe(200);
    expect(anonRes.headers.get('cache-control')).toContain('no-store');
    const anonHtml = await anonRes.text();
    expect(anonHtml).not.toContain(SECRET);
    expect(anonHtml).not.toContain(FIELD_SECRET);

    const home = await (await fetch(`${baseUrl}/`)).text();
    expect(home).not.toContain(SECRET);

    const memberRes = await fetch(`${baseUrl}/post/insider`, { headers: { Cookie: cookie } });
    expect(memberRes.headers.get('cache-control')).toContain('no-store');
    expect(await memberRes.text()).toContain(SECRET);
  }, 180_000);
});
