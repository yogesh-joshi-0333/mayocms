import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Wave-3 plugin/API/models/webhooks leftovers (tasks 137/140/141/145/150/151).
describe('wave3 api leftovers', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  let venueId = '';
  let publishedBookingId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const anon = (method: string, path: string) => fetch(`${baseUrl}${path}`, { method, headers: { Origin: baseUrl } });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wave3-api-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'W3',
      adminUsername: 'admin',
      adminEmail: 'a@w3.test',
      adminPassword: 'Password123',
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@w3.test', password: 'Password123' });
    adminCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(adminCookie).not.toBe('');

    const venue = await send('POST', '/api/v1/schema/models', {
      slug: 'venue',
      label: 'Venues',
      publicRead: true,
      fields: [{ name: 'title', label: 'Title', type: 'text', required: true }],
    });
    expect(venue.status, await venue.clone().text()).toBe(201);
    // A private model pointing at the venue, and a publishable public one.
    const note = await send('POST', '/api/v1/schema/models', {
      slug: 'secret_note',
      label: 'Secret notes',
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'venue', label: 'Venue', type: 'belongsTo', target: 'venue' },
      ],
    });
    expect(note.status, await note.clone().text()).toBe(201);
    const booking = await send('POST', '/api/v1/schema/models', {
      slug: 'booking',
      label: 'Bookings',
      publicRead: true,
      publishable: true,
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'venue', label: 'Venue', type: 'belongsTo', target: 'venue' },
      ],
    });
    expect(booking.status, await booking.clone().text()).toBe(201);

    const made = await send('POST', '/api/v1/models/venue', { title: 'Hall' });
    expect(made.status, await made.clone().text()).toBe(201);
    venueId = ((await made.json()) as { data: { id: string } }).data.id;
    const secret = await send('POST', '/api/v1/models/secret_note', { title: 'hidden', venue: venueId });
    expect(secret.status, await secret.clone().text()).toBe(201);
    const live = await send('POST', '/api/v1/models/booking', { title: 'Live', venue: venueId, status: 'published' });
    expect(live.status, await live.clone().text()).toBe(201);
    publishedBookingId = ((await live.json()) as { data: { id: string } }).data.id;
    const draft = await send('POST', '/api/v1/models/booking', { title: 'Draft', venue: venueId, status: 'draft' });
    expect(draft.status, await draft.clone().text()).toBe(201);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('include=related never names records the caller cannot read (tasks 150/151)', async () => {
    const res = await anon('GET', `/api/v1/models/venue/${venueId}?include=related`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { _related?: Record<string, Record<string, string[]>> } };
    // The private model is not named at all, and only the published booking shows.
    expect(body.data._related).toEqual({ booking: { venue: [publishedBookingId] } });
    // The admin still sees every related record.
    const adminRes = await send('GET', `/api/v1/models/venue/${venueId}?include=related`);
    const adminBody = (await adminRes.json()) as { data: { _related?: Record<string, Record<string, string[]>> } };
    expect(Object.keys(adminBody.data._related ?? {}).sort()).toEqual(['booking', 'secret_note']);
    expect(adminBody.data._related?.booking?.venue).toHaveLength(2);
  });

  it('webhook deliveries refuse an unknown event filter like the webhook list (tasks 140/145)', async () => {
    const made = await send('POST', '/api/v1/webhooks', { name: 'Hook', url: 'https://93.184.216.34/hook', events: ['save_post'] });
    expect(made.status, await made.clone().text()).toBe(201);
    const id = ((await made.json()) as { data: { webhook: { id: string } } }).data.webhook.id;
    const bad = await send('GET', `/api/v1/webhooks/${id}/deliveries?event=no_such_event`);
    expect(bad.status).toBe(422);
    const badBody = (await bad.json()) as { error: { details?: Array<{ path: string }> } };
    expect(badBody.error.details?.[0]?.path).toBe('event');
    const good = await send('GET', `/api/v1/webhooks/${id}/deliveries?event=save_post`);
    expect(good.status).toBe(200);
  });

  it('model definition reads carry an ETag and writes honour If-Match (task 141)', async () => {
    const read = await send('GET', '/api/v1/schema/models/venue');
    expect(read.status).toBe(200);
    const etag = read.headers.get('etag');
    expect(etag).toBeTruthy();
    const definition = ((await read.json()) as { data: Record<string, unknown> }).data;
    const cached = await send('GET', '/api/v1/schema/models/venue', undefined, { 'If-None-Match': etag! });
    expect(cached.status).toBe(304);
    // A stale If-Match refuses the write and changes nothing.
    const stale = await send('PUT', '/api/v1/schema/models/venue', { ...definition, label: 'Stale write' }, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    const after = await send('GET', '/api/v1/schema/models/venue');
    expect(((await after.json()) as { data: { label: string } }).data.label).toBe('Venues');
    // The current ETag lets the same write through.
    const fresh = await send('PUT', '/api/v1/schema/models/venue', { ...definition, label: 'Venues' }, { 'If-Match': etag! });
    expect(fresh.status, await fresh.clone().text()).toBe(200);
    // Deleting a definition is guarded the same way.
    await send('POST', '/api/v1/schema/models', { slug: 'throwaway', label: 'Throwaway', fields: [{ name: 'title', label: 'Title', type: 'text' }] });
    const staleDelete = await send('DELETE', '/api/v1/schema/models/throwaway?confirm=true', undefined, { 'If-Match': '"stale"' });
    expect(staleDelete.status).toBe(412);
    expect((await send('GET', '/api/v1/schema/models/throwaway')).status).toBe(200);
  });

  it('model batch operations honour a per-operation ifMatch (task 141)', async () => {
    const read = await send('GET', `/api/v1/models/venue/${venueId}`);
    const etag = read.headers.get('etag');
    expect(etag).toBeTruthy();
    const stale = await send('POST', '/api/v1/models/venue/batch', {
      operations: [{ op: 'update', id: venueId, data: { title: 'Stale batch write' }, ifMatch: '"stale"' }],
    });
    expect(stale.status).toBe(200);
    const staleBody = (await stale.json()) as { data: { results: Array<{ ok: boolean; error?: { httpStatus: number } }> } };
    expect(staleBody.data.results[0]?.ok).toBe(false);
    expect(staleBody.data.results[0]?.error?.httpStatus).toBe(412);
    const after = await send('GET', `/api/v1/models/venue/${venueId}`);
    expect(((await after.json()) as { data: { title: string } }).data.title).toBe('Hall');
    const fresh = await send('POST', '/api/v1/models/venue/batch', {
      operations: [{ op: 'update', id: venueId, data: { title: 'Hall' }, ifMatch: etag }],
    });
    const freshBody = (await fresh.json()) as { data: { results: Array<{ ok: boolean }> } };
    expect(freshBody.data.results[0]?.ok).toBe(true);
  });
});
