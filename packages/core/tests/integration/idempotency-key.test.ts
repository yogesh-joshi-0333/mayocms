import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

// example.com is the public webhook host below; answer it locally so the
// suite does not depend on the DNS of the machine it runs on.
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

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
    // A replayed answer was built for this signed-in actor; shared caches keep out.
    expect(retry.headers.get('cache-control')).toContain('no-store');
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

    // Same key and body under a different If-Match precondition is a different
    // request: it must not replay past the write guard.
    const preconditioned = await post(
      '/api/v1/content/post',
      { title: 'Idempotent Post', slug: 'idempotent-post', status: 'draft' },
      { 'Idempotency-Key': 'create-post-1', 'If-Match': '"some-other-version"' }
    );
    expect(preconditioned.status).toBe(422);
    expect(((await preconditioned.json()) as { error: { code: string } }).error.code).toBe('IDEMPOTENCY_KEY_REUSED');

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

  it('a no-store answer (webhook secret, invite link, privacy export) is never stored or replayed', async () => {
    const secrets: string[] = [];

    // Webhook create returns the signing secret once: private, no-store,
    // and a retry with the same key runs again instead of replaying it.
    const hookBody = { name: 'Notify', url: 'https://example.com/hook', events: ['save_post'] };
    const created = await post('/api/v1/webhooks', hookBody, { 'Idempotency-Key': 'webhook-create-1' });
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toContain('no-store');
    const createdBody = (await created.json()) as { data: { webhook: { id: string }; secret: string } };
    expect(createdBody.data.secret).toBeTruthy();
    secrets.push(createdBody.data.secret);

    const createdRetry = await post('/api/v1/webhooks', hookBody, { 'Idempotency-Key': 'webhook-create-1' });
    expect(createdRetry.status).toBe(201);
    expect(createdRetry.headers.get('idempotency-replayed')).toBeNull();
    const createdRetryBody = (await createdRetry.json()) as { data: { webhook: { id: string }; secret: string } };
    expect(createdRetryBody.data.webhook.id).not.toBe(createdBody.data.webhook.id);
    expect(createdRetryBody.data.secret).not.toBe(createdBody.data.secret);
    secrets.push(createdRetryBody.data.secret);

    // Rotating the secret is the same: shown once, never stored.
    const rotatePath = `/api/v1/webhooks/${createdBody.data.webhook.id}/rotate-secret`;
    const rotated = await post(rotatePath, {}, { 'Idempotency-Key': 'webhook-rotate-1' });
    expect(rotated.status).toBe(200);
    expect(rotated.headers.get('cache-control')).toContain('no-store');
    const rotatedBody = (await rotated.json()) as { data: { secret: string } };
    secrets.push(rotatedBody.data.secret);

    const rotatedRetry = await post(rotatePath, {}, { 'Idempotency-Key': 'webhook-rotate-1' });
    expect(rotatedRetry.status).toBe(200);
    expect(rotatedRetry.headers.get('idempotency-replayed')).toBeNull();
    const rotatedRetryBody = (await rotatedRetry.json()) as { data: { secret: string } };
    expect(rotatedRetryBody.data.secret).not.toBe(rotatedBody.data.secret);
    secrets.push(rotatedRetryBody.data.secret);

    // An invite with email unconfigured returns the invite link (a plain
    // set-your-password token, valid 7 days) in the answer: private,
    // no-store, and a retry with the same key runs again — here it meets
    // the account the first call created (409) instead of replaying the
    // stored link.
    const inviteBody = { email: 'invitee@idempotency.test', displayName: 'Invitee', roleId: 'author' };
    const invited = await post('/api/v1/users/invite', inviteBody, { 'Idempotency-Key': 'user-invite-1' });
    expect(invited.status).toBe(201);
    expect(invited.headers.get('cache-control')).toContain('private');
    expect(invited.headers.get('cache-control')).toContain('no-store');
    const invitedBody = (await invited.json()) as { data: { emailed: boolean; inviteLink?: string } };
    expect(invitedBody.data.emailed).toBe(false);
    expect(invitedBody.data.inviteLink).toContain('token=');
    secrets.push(invitedBody.data.inviteLink ?? '');
    const inviteToken = new URL(invitedBody.data.inviteLink ?? '').searchParams.get('token') ?? '';
    expect(inviteToken).toBeTruthy();
    secrets.push(inviteToken);

    const invitedRetry = await post('/api/v1/users/invite', inviteBody, { 'Idempotency-Key': 'user-invite-1' });
    expect(invitedRetry.status).toBe(409);
    expect(invitedRetry.headers.get('idempotency-replayed')).toBeNull();
    expect(invitedRetry.headers.get('cache-control')).toContain('no-store');
    await invitedRetry.text();

    // Any other no-store answer (the privacy export already sends it) is
    // likewise freed, not stored for 24 hours.
    const exportBody = { email: 'admin@idempotency.test' };
    const exported = await post('/api/v1/users/privacy/export', exportBody, { 'Idempotency-Key': 'privacy-export-1' });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('cache-control')).toContain('no-store');
    await exported.text();
    const exportedRetry = await post('/api/v1/users/privacy/export', exportBody, {
      'Idempotency-Key': 'privacy-export-1',
    });
    expect(exportedRetry.status).toBe(200);
    expect(exportedRetry.headers.get('idempotency-replayed')).toBeNull();
    await exportedRetry.text();

    // Nothing above left a stored body behind: no row for those paths,
    // and no stored answer anywhere contains a shown-once secret.
    const { db } = getDatabase(dbPath);
    const { idempotencyKeys } = schemaFor(db);
    const rows = await execAll(db.select().from(idempotencyKeys));
    expect(
      rows.filter((r) => r.path.includes('/webhooks') || r.path.includes('/users/invite') || r.path.includes('/privacy/export'))
    ).toHaveLength(0);
    for (const row of rows) {
      for (const secret of secrets) expect(row.responseBody ?? '').not.toContain(secret);
    }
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
