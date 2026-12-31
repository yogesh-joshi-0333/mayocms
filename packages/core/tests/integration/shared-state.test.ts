import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createDatabase, closeDatabase, type MayoDB } from '../../src/server/db/client.js';
import { createPostgresDatabase } from '../../src/server/db/postgres-client.js';
import { createMysqlDatabase } from '../../src/server/db/mysql-client.js';
import { runMigrations, runMysqlMigrations, runPostgresMigrations } from '../../src/server/db/migrate.js';
import { DbSharedState, holdsSingletonLease, type SharedState } from '../../src/server/services/shared/shared-state.js';
import { RouteCache } from '../../src/server/services/cache/route-cache.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createApp } from '../../src/server/app.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

/** Two stores on two separate connections to one database = two Mayo servers. */
interface Pair {
  a: SharedState;
  b: SharedState;
  rows: () => Promise<number>;
  close: () => Promise<void>;
}

async function sqlitePair(dir: string): Promise<Pair> {
  const path = join(dir, 'shared.db');
  const one = createDatabase(path);
  runMigrations(one.db);
  const two = createDatabase(path);
  return {
    a: new DbSharedState(one.db),
    b: new DbSharedState(two.db),
    rows: async () => (one.sqlite!.prepare('SELECT count(*) AS n FROM shared_state').get() as { n: number }).n,
    close: async () => {
      one.close();
      two.close();
    },
  };
}

async function postgresPair(url: string): Promise<Pair> {
  const one = createPostgresDatabase(url);
  await runPostgresMigrations(one.db);
  await one.pool.query('DELETE FROM shared_state');
  const two = createPostgresDatabase(url);
  return {
    a: new DbSharedState(one.db as unknown as MayoDB),
    b: new DbSharedState(two.db as unknown as MayoDB),
    rows: async () => Number((await one.pool.query('SELECT count(*) AS n FROM shared_state')).rows[0]!.n),
    close: async () => {
      await one.close();
      await two.close();
    },
  };
}

async function mysqlPair(url: string): Promise<Pair> {
  const one = createMysqlDatabase(url);
  await runMysqlMigrations(one.db);
  await one.pool.query('DELETE FROM shared_state');
  const two = createMysqlDatabase(url);
  return {
    a: new DbSharedState(one.db as unknown as MayoDB),
    b: new DbSharedState(two.db as unknown as MayoDB),
    rows: async () => Number(((await one.pool.query('SELECT count(*) AS n FROM shared_state'))[0] as Array<{ n: number }>)[0]!.n),
    close: async () => {
      await one.close();
      await two.close();
    },
  };
}

const pgUrl = process.env.DATABASE_CLIENT === 'postgres' ? process.env.DATABASE_URL : undefined;
const mysqlUrl = process.env.DATABASE_CLIENT === 'mysql' ? process.env.DATABASE_URL : undefined;
const backends: Array<[string, (dir: string) => Promise<Pair>, boolean]> = [
  ['SQLite', sqlitePair, false],
  ['PostgreSQL', () => postgresPair(pgUrl!), !pgUrl],
  ['MySQL', () => mysqlPair(mysqlUrl!), !mysqlUrl],
];

describe.each(backends)('B10 shared state across two servers (%s)', (_name, open, skip) => {
  let dir: string;
  let pair: Pair;

  beforeAll(async () => {
    if (skip) return;
    dir = mkdtempSync(join(tmpdir(), 'mayo-shared-'));
    pair = await open(dir);
  });

  afterAll(async () => {
    if (skip) return;
    await pair.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it.skipIf(skip)('shares rate-limit counters and starts a new window after expiry', async () => {
    const now = 1_000_000;
    expect((await pair.a.hit('rl:t', '1.2.3.4', 60_000, now)).count).toBe(1);
    expect((await pair.b.hit('rl:t', '1.2.3.4', 60_000, now + 1)).count).toBe(2);
    const third = await pair.a.hit('rl:t', '1.2.3.4', 60_000, now + 2);
    expect(third).toEqual({ count: 3, resetAt: now + 60_000 });
    expect((await pair.b.hit('rl:t', '5.6.7.8', 60_000, now)).count).toBe(1);
    expect(Object.fromEntries(await pair.b.counts('rl:t', ['1.2.3.4', '5.6.7.8', '9.9.9.9'], now + 3))).toEqual({ '1.2.3.4': 3, '5.6.7.8': 1 });
    expect((await pair.a.counts('rl:t', ['1.2.3.4'], now + 60_000)).size).toBe(0);
    expect((await pair.b.hit('rl:t', '1.2.3.4', 60_000, now + 60_000)).count).toBe(1);
  });

  it.skipIf(skip)('lets a challenge be used once, even when both servers race for it', async () => {
    await pair.a.put('passkey', 'c1', 'user-1', 60_000);
    expect(await pair.b.take('passkey', 'c1')).toBe('user-1');
    expect(await pair.a.take('passkey', 'c1')).toBeNull();

    for (let i = 0; i < 5; i++) {
      await pair.a.put('passkey', `race${i}`, '', 60_000);
      const results = await Promise.all([pair.a.take('passkey', `race${i}`), pair.b.take('passkey', `race${i}`)]);
      expect(results.filter((r) => r !== null)).toHaveLength(1);
    }

    await pair.a.put('passkey', 'old', '', 1_000, 0);
    expect(await pair.b.take('passkey', 'old', 5_000)).toBeNull();
  });

  it.skipIf(skip)('gives the lease to one server and hands it over after expiry', async () => {
    const now = Date.now();
    expect(await pair.a.acquireLease('job', 'A', 30_000, now)).toBe(true);
    expect(await pair.b.acquireLease('job', 'B', 30_000, now + 1)).toBe(false);
    expect(await pair.a.acquireLease('job', 'A', 30_000, now + 10_000)).toBe(true); // renewed until now+40s
    expect(await pair.b.acquireLease('job', 'B', 30_000, now + 35_000)).toBe(false);
    expect(await pair.b.acquireLease('job', 'B', 30_000, now + 40_000)).toBe(true);
    expect(await pair.a.acquireLease('job', 'A', 30_000, now + 40_001)).toBe(false);
  });

  it.skipIf(skip)('clears cached pages on server B when server A invalidates', async () => {
    const cacheA = new RouteCache(10, 60_000, () => pair.a, 0);
    const cacheB = new RouteCache(10, 60_000, () => pair.b, 0);
    const page = { html: '<p>old</p>', statusCode: 200, contentType: 'text/html' };
    await cacheB.syncShared();
    cacheB.set('/', page);
    expect(await cacheB.syncShared()).toBe(false);
    expect(cacheB.get('/')).not.toBeNull();

    cacheA.invalidateAll();
    await vi.waitFor(async () => {
      await cacheB.syncShared();
      expect(cacheB.get('/')).toBeNull();
    });
  });

  it.skipIf(skip)('cleanup removes expired rows but keeps versions', async () => {
    await pair.a.put('passkey', 'stale', '', 1_000, 0);
    await pair.a.bumpVersion('kept');
    const before = await pair.rows();
    await pair.b.cleanup(Date.now() + 10 * 60_000);
    expect(await pair.rows()).toBeLessThan(before);
    expect(await pair.b.getVersion('kept')).toBe(1);
    // Only versions (no expiry) survive a cleanup far in the future.
    await pair.b.cleanup(Number.MAX_SAFE_INTEGER - 1);
    expect(await pair.rows()).toBe(2); // version:kept and version:route-cache
  });
});

describe('B10 MAYO_SHARED_STATE=db wiring in the app (SQLite)', () => {
  let dir: string;
  let server: Server;
  let baseUrl: string;
  let other: ReturnType<typeof createDatabase>;
  let serverB: DbSharedState;
  const prev = {
    site: process.env.MAYO_SITE_DIR,
    db: process.env.DATABASE_PATH,
    mode: process.env.MAYO_SHARED_STATE,
    client: process.env.DATABASE_CLIENT,
    url: process.env.DATABASE_URL,
  };
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-shared-app-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    process.env.MAYO_SHARED_STATE = 'db';
    delete process.env.DATABASE_CLIENT;
    delete process.env.DATABASE_URL;
    loadEnvConfig(true);
    closeDatabase();
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Shared Site',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      }),
    });
    expect(install.status, await install.clone().text()).toBe(200);
    // A second connection to the same file stands in for another Mayo server.
    other = createDatabase(process.env.DATABASE_PATH);
    serverB = new DbSharedState(other.db);
  });

  afterAll(() => {
    server?.close();
    other?.close();
    closeDatabase();
    restore('MAYO_SITE_DIR', prev.site);
    restore('DATABASE_PATH', prev.db);
    restore('MAYO_SHARED_STATE', prev.mode);
    restore('DATABASE_CLIENT', prev.client);
    restore('DATABASE_URL', prev.url);
    loadEnvConfig(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('counts requests from other servers in the same rate-limit budget', async () => {
    const search = () => fetch(`${baseUrl}/api/v1/search?q=hello`).then((r) => r.status);
    expect(await search()).toBe(200);
    const row = other.sqlite!.prepare("SELECT key FROM shared_state WHERE key LIKE 'rl:search:%'").get() as { key: string };
    const ip = row.key.slice('rl:search:'.length);
    // Server B uses up the rest of this visitor's budget.
    for (let i = 1; i < loadEnvConfig().SEARCH_RATE_LIMIT_MAX; i++) await serverB.hit('rl:search', ip, 60_000);
    expect(await search()).toBe(429);
  });

  it('stores passkey challenges where another server can consume them (once)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/auth/passkeys/login/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { challenge: string } };
    expect(await serverB.take('passkey', data.challenge)).toBe('');
    expect(await serverB.take('passkey', data.challenge)).toBeNull();
  });

  it('only one server holds the singleton lease', async () => {
    expect(await holdsSingletonLease()).toBe(true);
    expect(await serverB.acquireLease('singleton', 'server-b', 30_000)).toBe(false);
  });

  it('drops cached pages when another server publishes', async () => {
    const home = () => fetch(`${baseUrl}/`).then((r) => r.headers.get('x-cache'));
    await home();
    expect(await home()).toBe('HIT');
    await serverB.bumpVersion('route-cache');
    // Versions are checked at most every 2 s.
    await new Promise((r) => setTimeout(r, 2_100));
    expect(await home()).toBe('MISS');
  });

});
