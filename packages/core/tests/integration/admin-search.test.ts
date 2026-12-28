import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// ADM-SEARCH-001: the admin command palette search. Groups are filtered on the server by what
// the signed-in user may read; the client never decides who sees Users, Content or Media.
describe('admin global search (command palette)', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  interface Group {
    id: string;
    label: string;
    items: Array<{ id: string; title: string; subtitle?: string; path: string }>;
  }
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      json: (await res.json().catch(() => ({}))) as {
        data?: { query?: string; groups?: Group[]; post?: { id: string } };
        error?: { code: string };
      },
    };
  };
  const search = async (who: string, q: string) => {
    const r = await call(who, 'GET', `/api/v1/search/admin?q=${encodeURIComponent(q)}`);
    return { ...r, groups: r.json.data?.groups ?? [] };
  };
  const group = (groups: Group[], id: string) => groups.find((g) => g.id === id);
  const titles = (groups: Group[], id: string) => (group(groups, id)?.items ?? []).map((i) => i.title);
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookies[who], who).toBeTruthy();
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-admin-search-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'S', adminUsername: 'owner', adminEmail: 'owner@s.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@s.test', 'Password123');
    for (const [who, roleId] of [['contrib', 'contributor'], ['editor', 'editor'], ['sub', 'subscriber']] as const) {
      const made = await call('owner', 'POST', '/api/v1/users', {
        username: who,
        email: `${who}@s.test`,
        displayName: who === 'contrib' ? 'Connie Contributor' : who,
        password: 'Password123!',
        roleId,
      });
      expect(made.status, who).toBe(201);
      await login(who, `${who}@s.test`, 'Password123!');
    }
    // Owner content: one published, one draft only editors may see, one in the trash.
    for (const post of [
      { title: 'Alpha published', slug: 'alpha-published', status: 'published' },
      { title: 'Alpha owner draft', slug: 'alpha-owner-draft', status: 'draft' },
      { title: 'Alpha trashed', slug: 'alpha-trashed', status: 'trash' },
      { title: '100% Alpha', slug: 'hundred-alpha', status: 'published' },
    ]) {
      expect((await call('owner', 'POST', '/api/v1/content/post', post)).status, post.slug).toBe(201);
    }
    // The contributor's own draft.
    expect((await call('contrib', 'POST', '/api/v1/content/post', { title: 'Alpha mine', slug: 'alpha-mine', status: 'draft' })).status).toBe(201);

    // Media and bulk rows for the per-group cap, straight in the database.
    const { db } = getDatabase();
    const { mediaAssets, posts, users } = schemaFor(db);
    const now = new Date().toISOString();
    const [ownerRow] = await execAll(db.select({ id: users.id }).from(users));
    await execRun(
      db.insert(mediaAssets).values([
        { id: 'media-alpha', fileName: 'alpha-cover.webp', originalName: 'alpha-cover.png', mimeType: 'image/png', fileSize: 1, variantsJson: '{}', uploadedBy: ownerRow.id, createdAt: now, altText: 'Alpha cover art' },
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `media-cap-${i}`,
          fileName: `captest-${i}.webp`,
          originalName: `captest-${i}.png`,
          mimeType: 'image/png',
          fileSize: 1,
          variantsJson: '{}', // the upload path always writes it; PostgreSQL requires it
          uploadedBy: ownerRow.id,
          createdAt: now,
        })),
      ])
    );
    await execRun(
      db.insert(posts).values(
        Array.from({ length: 10 }, (_, i) => ({
          id: `post-cap-${i}`,
          postTypeSlug: 'post',
          title: `Captest post ${i}`,
          slug: `captest-post-${i}`,
          contentBlocks: '[]',
          status: 'published' as const,
          authorId: ownerRow.id,
          createdAt: now,
          updatedAt: now,
        }))
      )
    );
    await execRun(
      db.insert(users).values(
        Array.from({ length: 10 }, (_, i) => ({
          id: `user-cap-${i}`,
          username: `captest${i}`,
          email: `captest${i}@s.test`,
          passwordHash: 'not-a-real-hash',
          displayName: `Captest User ${i}`,
          roleId: 'subscriber',
          createdAt: now,
          updatedAt: now,
        }))
      )
    );
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses visitors', async () => {
    expect((await search('', 'Alpha')).status).toBe(401);
  });

  it('a contributor sees published and own content, media, and no Users group', async () => {
    const { status, groups } = await search('contrib', 'Alpha');
    expect(status).toBe(200);
    expect(titles(groups, 'content')).toContain('Alpha published');
    expect(titles(groups, 'content')).toContain('Alpha mine');
    expect(titles(groups, 'content')).not.toContain('Alpha owner draft');
    expect(titles(groups, 'content')).not.toContain('Alpha trashed');
    expect(group(groups, 'users')).toBeUndefined();
    expect(titles(groups, 'media')).toContain('alpha-cover.png');
    const item = group(groups, 'content')!.items.find((i) => i.title === 'Alpha mine')!;
    expect(item.path).toMatch(/^\/admin\/content\/post\/edit\/.+/);
    expect(item.subtitle).toContain('draft');
  });

  it('an editor sees other drafts but still no Users group', async () => {
    const { groups } = await search('editor', 'Alpha');
    expect(titles(groups, 'content')).toContain('Alpha owner draft');
    expect(titles(groups, 'content')).not.toContain('Alpha trashed');
    expect(group(groups, 'users')).toBeUndefined();
  });

  it('users:manage sees a Users group that links to the filtered users screen', async () => {
    const { groups } = await search('owner', 'connie');
    const item = group(groups, 'users')!.items.find((i) => i.title === 'Connie Contributor');
    expect(item).toBeTruthy();
    expect(item!.subtitle).toContain('contrib@s.test');
    expect(item!.path).toBe('/admin/users?search=contrib');
    expect(JSON.stringify(groups)).not.toContain('passwordHash');
  });

  it('a subscriber gets no Content or Users group, but may search media', async () => {
    const { groups } = await search('sub', 'Alpha');
    expect(group(groups, 'content')).toBeUndefined();
    expect(group(groups, 'users')).toBeUndefined();
    expect(titles(groups, 'media')).toContain('alpha-cover.png');
  });

  it('caps every group at 8', async () => {
    const { groups } = await search('owner', 'captest');
    expect(group(groups, 'content')!.items).toHaveLength(8);
    expect(group(groups, 'users')!.items).toHaveLength(8);
    expect(group(groups, 'media')!.items).toHaveLength(8);
  });

  it('treats % and _ as literal characters, not wildcards', async () => {
    expect(titles((await search('owner', '100%')).groups, 'content')).toEqual(['100% Alpha']);
    expect(titles((await search('owner', '%')).groups, 'content')).toEqual(['100% Alpha']);
    expect(titles((await search('owner', 'alpha_mine')).groups, 'content')).toEqual([]);
  });

  it('an empty search returns the allowed groups with no items', async () => {
    const { status, groups } = await search('contrib', '   ');
    expect(status).toBe(200);
    expect(group(groups, 'users')).toBeUndefined();
    for (const g of groups) expect(g.items).toEqual([]);
  });

  it('rejects an over-long or repeated search word', async () => {
    expect((await search('owner', 'x'.repeat(101))).status).toBe(400);
    expect((await call('owner', 'GET', '/api/v1/search/admin?q=a&q=b')).status).toBe(400);
  });
});
