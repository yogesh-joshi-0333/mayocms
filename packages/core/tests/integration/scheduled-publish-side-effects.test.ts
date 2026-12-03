import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { publishDueScheduledPosts } from '../../src/server/services/content/scheduler.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('scheduled publishing has the same side effects as publishing by hand', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(process.env.DATABASE_PATH).db;
  let cookie = '';

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-schedpub-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Jobs',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('a due scheduled public post becomes searchable and fires save_post', async () => {
    const create = async (slug: string, title: string, extra: Record<string, unknown> = {}) => {
      const res = await fetch(`${baseUrl}/api/v1/content/post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
        body: JSON.stringify({ title, slug, status: 'scheduled', publishedAt: new Date(Date.now() + 3_600_000).toISOString(), ...extra }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
    };
    const id = await create('quokka-news', 'Quokkalicious announcement');
    const membersId = await create('members-quokka', 'Quokkalicious members only', { visibility: 'members' });

    const saved: Array<{ postId: string; status: string }> = [];
    pluginEngine.hooks.on<{ postId: string; status: string }>('save_post', (p) => {
      saved.push(p);
    }, 10, 'test');

    const later = new Date(Date.now() + 2 * 3_600_000).toISOString();
    expect(await publishDueScheduledPosts(db(), later)).toBe(2);

    const search = (await (await fetch(`${baseUrl}/api/v1/search?q=Quokkalicious`)).json()) as { data: { items: Array<{ id: string }> } };
    const found = search.data.items.map((i) => i.id);
    expect(found).toContain(id);
    expect(found).not.toContain(membersId);
    expect(saved).toContainEqual(expect.objectContaining({ postId: id, status: 'published' }));
  });
});
