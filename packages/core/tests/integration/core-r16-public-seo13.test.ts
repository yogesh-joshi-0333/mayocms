import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 16 public/SEO: passkey endpoints, NodeInfo and WebFinger discovery.
describe('r16 public seo13', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r16-seo-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'R16 Site', adminUsername: 'admin', adminEmail: 'a@r16.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date(Date.now() - 86_400_000).toISOString();
    await execRun(
      db.insert(posts).values({
        id: 'hello-r16',
        postTypeSlug: 'post',
        title: 'Hello discovery',
        slug: 'hello-r16',
        contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: 'Body.' }] }]),
        status: 'published' as const,
        authorId: admin!.id,
        excerpt: 'A short hello',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    );
    // A suspended author with a public post must stay undiscoverable.
    await execRun(
      db.insert(users).values({
        id: 'suspended-r16',
        username: 'ghost',
        email: 'ghost@r16.test',
        passwordHash: 'x',
        displayName: 'Ghost',
        roleId: admin!.roleId,
        status: 'suspended' as const,
        createdAt: now,
        updatedAt: now,
      })
    );
    await execRun(
      db.insert(posts).values({
        id: 'ghost-r16',
        postTypeSlug: 'post',
        title: 'Ghost post',
        slug: 'ghost-r16',
        contentBlocks: '[]',
        status: 'published' as const,
        authorId: 'suspended-r16',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    );
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('serves the passkey endpoints document', async () => {
    const res = await fetch(`${baseUrl}/.well-known/passkey-endpoints`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = (await res.json()) as { enroll: string; manage: string };
    expect(doc.enroll).toMatch(/\/admin\/account$/);
    expect(doc.manage).toBe(doc.enroll);
  });

  it('serves NodeInfo discovery and the 2.1 document with honest counts', async () => {
    const discovery = await fetch(`${baseUrl}/.well-known/nodeinfo`);
    expect(discovery.status).toBe(200);
    expect(discovery.headers.get('access-control-allow-origin')).toBe('*');
    const links = ((await discovery.json()) as { links: Array<{ rel: string; href: string }> }).links;
    expect(links[0]!.rel).toBe('http://nodeinfo.diaspora.software/ns/schema/2.1');
    expect(links[0]!.href).toMatch(/\/nodeinfo\/2\.1$/);

    const res = await fetch(`${baseUrl}/nodeinfo/2.1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = (await res.json()) as {
      version: string;
      software: { name: string; version: string };
      protocols: string[];
      openRegistrations: boolean;
      usage: { users: { total: number; activeMonth: number }; localPosts: number; localComments: number };
      metadata: { nodeName: string };
    };
    expect(doc.version).toBe('2.1');
    expect(doc.software.name).toBe('mayocms');
    expect(doc.software.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(doc.protocols).toEqual([]);
    expect(doc.openRegistrations).toBe(false);
    // The suspended user is not an active user; the seeded public posts
    // count (the installer's sample posts are public too, so at least 2).
    expect(doc.usage.users.total).toBe(1);
    expect(doc.usage.localPosts).toBeGreaterThanOrEqual(2);
    expect(doc.usage.localComments).toBe(0);
    expect(doc.metadata.nodeName).toBe('R16 Site');
  });

  it('answers WebFinger for a public author and hides everyone else', async () => {
    // SITE_URL defaults to http://localhost:4444 in tests.
    const res = await fetch(`${baseUrl}/.well-known/webfinger?resource=${encodeURIComponent('acct:admin@localhost:4444')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/jrd+json');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const doc = (await res.json()) as { subject: string; aliases: string[]; links: Array<{ rel: string; href: string }> };
    expect(doc.subject).toBe('acct:admin@localhost:4444');
    expect(doc.aliases[0]).toMatch(/\/author\/admin$/);
    expect(doc.links.some((l) => l.rel === 'http://webfinger.net/rel/profile-page')).toBe(true);
    expect(JSON.stringify(doc)).not.toContain('a@r16.test');

    // rel filtering returns only the asked-for links.
    const filtered = await fetch(
      `${baseUrl}/.well-known/webfinger?resource=${encodeURIComponent('acct:admin@localhost:4444')}&rel=${encodeURIComponent('http://webfinger.net/rel/profile-page')}`
    );
    const filteredDoc = (await filtered.json()) as { links: Array<{ rel: string }> };
    expect(filteredDoc.links).toHaveLength(1);

    for (const resource of ['acct:ghost@localhost:4444', 'acct:nobody@localhost:4444', 'acct:admin@other.test']) {
      const hidden = await fetch(`${baseUrl}/.well-known/webfinger?resource=${encodeURIComponent(resource)}`);
      expect(hidden.status, resource).toBe(404);
    }
    const missing = await fetch(`${baseUrl}/.well-known/webfinger`);
    expect(missing.status).toBe(400);
  });
});
