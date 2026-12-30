import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import {
  abandonIdempotentRequest,
  beginIdempotentRequest,
  completeIdempotentRequest,
  purgeExpiredIdempotencyKeys,
} from '../../src/server/services/http/idempotency.js';

describe('Idempotency-Key (141): stored answers for authenticated API writes', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, ...headers },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-idempotency-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Idempotency Site',
        adminUsername: 'admin',
        adminEmail: 'admin@idempotency.test',
        adminPassword: 'Password123!',
      }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@idempotency.test', password: 'Password123!' }),
    });
    adminCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(adminCookie).not.toBe('');
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('a retried create replays the stored answer and creates only one post', async () => {
    const body = { title: 'Idempotent Post', slug: 'idempotent-post', status: 'draft' };
    const first = await post('/api/v1/content/post', body, { 'Idempotency-Key': 'create-post-1' });
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotency-replayed')).toBeNull();
    const firstBody = (await first.json()) as { data: { post: { id: string } } };

    const retry = await post('/api/v1/content/post', body, { 'Idempotency-Key': 'create-post-1' });
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotency-replayed')).toBe('true');
    const retryBody = (await retry.json()) as { data: { post: { id: string } } };
    expect(retryBody.data.post.id).toBe(firstBody.data.post.id);

    const { db } = getDatabase(dbPath);
    const { posts } = schemaFor(db);
    const rows = await execAll(db.select({ id: posts.id }).from(posts).where(eq(posts.slug, 'idempotent-post')));
    expect(rows).toHaveLength(1);
  });

  it('the same key with a different request is refused, and a bad key is a 400', async () => {
    const reused = await post(
      '/api/v1/content/post',
      { title: 'Other Post', slug: 'other-post', status: 'draft' },
      { 'Idempotency-Key': 'create-post-1' }
    );
    expect(reused.status).toBe(422);
    expect(((await reused.json()) as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const bad = await post(
      '/api/v1/content/post',
      { title: 'Bad Key', slug: 'bad-key', status: 'draft' },
      { 'Idempotency-Key': 'has space' }
    );
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('anonymous requests are never stored or replayed', async () => {
    const anon = () =>
      fetch(`${baseUrl}/api/v1/content/post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'anon-1' },
        body: JSON.stringify({ title: 'Anon', slug: 'anon-post', status: 'draft' }),
      });
    const first = await anon();
    const second = await anon();
    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(second.headers.get('idempotency-replayed')).toBeNull();
  });

  it('service: in-progress, mismatch, abandon, expiry and scope isolation', async () => {
    const { db } = getDatabase(dbPath);
    const input = { scope: 'user:a', key: 'svc-1', method: 'POST', path: '/api/v1/things', body: { n: 1 } };
    const begun = await beginIdempotentRequest(db, input);
    expect(begun.kind).toBe('new');

    const concurrent = await beginIdempotentRequest(db, input);
    expect(concurrent.kind).toBe('in_progress');

    const mismatch = await beginIdempotentRequest(db, { ...input, body: { n: 2 } });
    expect(mismatch.kind).toBe('mismatch');

    // Another actor with the same key is a different record entirely.
    const otherScope = await beginIdempotentRequest(db, { ...input, scope: 'user:b' });
    expect(otherScope.kind).toBe('new');
    if (otherScope.kind === 'new') await abandonIdempotentRequest(db, otherScope.id);

    if (begun.kind === 'new') {
      await completeIdempotentRequest(db, begun.id, {
        status: 201,
        body: '{"ok":true}',
        contentType: 'application/json; charset=utf-8',
      });
    }
    const replay = await beginIdempotentRequest(db, input);
    expect(replay.kind).toBe('replay');
    if (replay.kind === 'replay') {
      expect(replay.status).toBe(201);
      expect(replay.body).toBe('{"ok":true}');
    }

    // An abandoned (failed) request frees the key for a real retry.
    const failing = { ...input, key: 'svc-2' };
    const begun2 = await beginIdempotentRequest(db, failing);
    expect(begun2.kind).toBe('new');
    if (begun2.kind === 'new') await abandonIdempotentRequest(db, begun2.id);
    expect((await beginIdempotentRequest(db, failing)).kind).toBe('new');

    // Expired records are purged and the key can be used again.
    const { idempotencyKeys } = schemaFor(db);
    await execRun(
      db.update(idempotencyKeys).set({ expiresAt: '2000-01-01T00:00:00.000Z' }).where(eq(idempotencyKeys.scope, 'user:a'))
    );
    expect(await purgeExpiredIdempotencyKeys(db)).toBeGreaterThanOrEqual(1);
    expect((await beginIdempotentRequest(db, input)).kind).toBe('new');
  });
});
