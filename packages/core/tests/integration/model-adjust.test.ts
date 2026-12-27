import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { adjustRecordNumber, createRecord, getRecord } from '../../src/server/services/schema/model-service.js';
import { testDialect } from '../helpers/dialect.js';

describe('a number field can be changed in one step, and never below the limit', () => {
  let site: string;
  let server: Server;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-adjust-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, cookie = '') =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'R', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' } });
    const login = await post('/api/v1/auth/login', { email: 'admin@example.com', password: 'SuperSecret123!' });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const made = await post('/api/v1/schema/models', { slug: 'item', label: 'Items', fields: [{ name: 'name', label: 'Name', type: 'text' }, { name: 'stock', label: 'Stock', type: 'number' }] }, cookie);
    expect(made.status, await made.clone().text()).toBeLessThan(300);
  }, 120_000);

  afterAll(async () => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('two orders for the last items at the same moment: only the ones that fit are taken', async () => {
    const conn = getDatabase();
    const item = await createRecord(conn, 'item', { name: 'mug', stock: 5 }, { canPublish: true });
    const out = await Promise.all([1, 2, 3].map(() => adjustRecordNumber(conn, 'item', item.id, 'stock', -2)));
    expect(out.filter((o) => o?.applied).length).toBe(2);
    expect(out.filter((o) => o && !o.applied).length).toBe(1);
    expect((await getRecord(conn, 'item', item.id))?.stock).toBe(1);
  });

  it('puts stock back, and a missing record, an empty value or a text field change nothing', async () => {
    const conn = getDatabase();
    const item = await createRecord(conn, 'item', { name: 'cup', stock: 1 }, { canPublish: true });
    expect((await adjustRecordNumber(conn, 'item', item.id, 'stock', 4))?.record.stock).toBe(5);
    expect(await adjustRecordNumber(conn, 'item', 'nope', 'stock', -1)).toBeNull();
    const open = await createRecord(conn, 'item', { name: 'unlimited' }, { canPublish: true });
    expect((await adjustRecordNumber(conn, 'item', open.id, 'stock', -1))?.applied).toBe(false);
    await expect(adjustRecordNumber(conn, 'item', item.id, 'name', 1)).rejects.toThrow(/number/);
    await expect(adjustRecordNumber(conn, 'item', item.id, 'stock', Number.NaN)).rejects.toThrow(/number/);
  });

  it('the limit can be changed per call', async () => {
    const conn = getDatabase();
    const item = await createRecord(conn, 'item', { name: 'pen', stock: 3 }, { canPublish: true });
    expect((await adjustRecordNumber(conn, 'item', item.id, 'stock', -5, { min: -10 }))?.record.stock).toBe(-2);
    expect((await adjustRecordNumber(conn, 'item', item.id, 'stock', -9, { min: -10 }))?.applied).toBe(false);
  });
});
