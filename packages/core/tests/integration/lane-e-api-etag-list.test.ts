import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { mediaAssets, users } from '../../src/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Lane E (tasks 140/141): settings and media issue ETags on read, so their
// writes must honour If-Match; content-list filter refusals carry details.
describe('lane E: If-Match on settings/media, list filter details', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-lane-e-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'LaneE', adminUsername: 'owner', adminEmail: 'owner@h.test', adminPassword: 'SuperSecret123!' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'owner@h.test', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).toBeTruthy();
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('settings PATCH with a stale If-Match answers 412 and writes nothing; current ETag passes', async () => {
    const read = await send('GET', '/api/v1/settings');
    const etag = read.headers.get('etag');
    expect(etag).toBeTruthy();
    const stale = await send('PATCH', '/api/v1/settings', { siteTitle: 'Stale write' }, { 'If-Match': '"not-the-current-etag"' });
    expect(stale.status).toBe(412);
    const after = (await (await send('GET', '/api/v1/settings')).json()) as { data: { siteTitle: string } };
    expect(after.data.siteTitle).toBe('LaneE');
    const ok = await send('PATCH', '/api/v1/settings', { siteTitle: 'Fresh write' }, { 'If-Match': etag! });
    expect(ok.status).toBe(200);
    // No header keeps working (backward compatible).
    expect((await send('PATCH', '/api/v1/settings', { siteTagline: 'no header' })).status).toBe(200);
  });

  it('media PATCH/DELETE with a stale If-Match answer 412; current ETag passes', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const owner = await db.select({ id: users.id }).from(users).where(eq(users.username, 'owner'));
    await execRun(db.insert(mediaAssets).values({
      id: 'lane-e-media', fileName: 'lane-e.webp', originalName: 'lane-e.png', mimeType: 'image/webp',
      fileSize: 1, variantsJson: '{}', uploadedBy: owner[0]!.id, altText: 'before',
    }));
    const read = await send('GET', '/api/v1/media/lane-e-media');
    expect(read.status).toBe(200);
    const etag = read.headers.get('etag');
    expect(etag).toBeTruthy();
    const stale = await send('PATCH', '/api/v1/media/lane-e-media', { altText: 'stale' }, { 'If-Match': '"nope"' });
    expect(stale.status).toBe(412);
    const ok = await send('PATCH', '/api/v1/media/lane-e-media', { altText: 'after' }, { 'If-Match': etag! });
    expect(ok.status).toBe(200);
    const staleDelete = await send('DELETE', '/api/v1/media/lane-e-media', undefined, { 'If-Match': etag! });
    expect(staleDelete.status).toBe(412);
  });

  it('content list filter refusal carries error.details naming the filter', async () => {
    const res = await send('GET', '/api/v1/content/post?sort=password');
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { details?: Array<{ path: string; message: string }> } };
    expect(json.error.details).toEqual([expect.objectContaining({ path: 'sort' })]);
    const sticky = await send('GET', '/api/v1/content/post?sticky=maybe');
    const stickyJson = (await sticky.json()) as { error: { details?: Array<{ path: string }> } };
    expect(stickyJson.error.details?.[0]?.path).toBe('sticky');
  });
});
