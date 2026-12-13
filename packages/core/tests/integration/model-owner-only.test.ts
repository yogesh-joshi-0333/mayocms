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

// "ownerOnly" models: people see and change only the records they created; `model:<slug>:all` sees every one.
describe('owner-only model records', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  type Rec = { id: string; title: string; owner_id?: string | null };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookies[who] ?? '' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string, email: string, password: string) => {
    cookies[who] = ((await send('nobody', 'POST', '/api/v1/auth/login', { email, password })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };
  const list = async (who: string, query = '') => {
    const res = await send(who, 'GET', `/api/v1/models/ticket${query}`);
    return ((await res.json()) as { data: { items: Rec[]; pagination?: { total: number } } }).data.items.map((r) => r.title).sort();
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-owner-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('nobody', 'POST', '/api/v1/setup/install', { siteTitle: 'O', adminUsername: 'admin', adminEmail: 'a@o.test', adminPassword: 'Password123' });
    await login('admin', 'a@o.test', 'Password123');

    const model = await send('admin', 'POST', '/api/v1/schema/models', { slug: 'ticket', label: 'Tickets', ownerOnly: true, fields: [{ name: 'title', label: 'Title', type: 'text', required: true }] });
    expect(model.status, await model.clone().text()).toBe(201);
    const role = await send('admin', 'POST', '/api/v1/users/roles', {
      name: 'Customer',
      description: 'c',
      permissions: ['model:ticket:read', 'model:ticket:create', 'model:ticket:update', 'model:ticket:delete'],
    });
    expect(role.status, await role.clone().text()).toBe(201);
    const roleId = ((await role.json()) as { data: { id: string } }).data.id;
    for (const name of ['ann', 'bob']) {
      const user = await send('admin', 'POST', '/api/v1/users', { username: name, email: `${name}@o.test`, displayName: name, password: 'Password123!', roleId });
      expect(user.status, await user.clone().text()).toBe(201);
      await login(name, `${name}@o.test`, 'Password123!');
    }
    for (const [who, title] of [['ann', 'ann printer'], ['bob', 'bob screen']] as const) {
      const made = await send(who, 'POST', '/api/v1/models/ticket', { title });
      expect(made.status, await made.clone().text()).toBe(201);
    }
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

  it('each person lists only their own records; an administrator lists all', async () => {
    expect(await list('ann')).toEqual(['ann printer']);
    expect(await list('bob')).toEqual(['bob screen']);
    expect(await list('admin')).toEqual(['ann printer', 'bob screen']);
    // Search, filters and the WordPress API give no way round it.
    expect(await list('ann', '?search=screen')).toEqual([]);
    expect(await list('ann', '?title=bob%20screen')).toEqual([]);
    const wp = (await (await send('ann', 'GET', '/wp-json/wp/v2/ticket')).json()) as Array<Record<string, unknown>>;
    expect(wp).toHaveLength(1);
  });

  it('someone else\'s record cannot be read, changed or deleted', async () => {
    const res = await send('admin', 'GET', '/api/v1/models/ticket');
    const bobs = ((await res.json()) as { data: { items: Rec[] } }).data.items.find((r) => r.title === 'bob screen')!;
    expect(bobs.owner_id).toBeTruthy();
    expect((await send('ann', 'GET', `/api/v1/models/ticket/${bobs.id}`)).status).toBe(404);
    expect((await send('ann', 'PUT', `/api/v1/models/ticket/${bobs.id}`, { title: 'taken' })).status).toBe(404);
    expect((await send('ann', 'DELETE', `/api/v1/models/ticket/${bobs.id}`)).status).toBe(404);
    expect((await send('nobody', 'GET', `/api/v1/models/ticket/${bobs.id}`)).status).not.toBe(200);
    expect((await send('bob', 'PUT', `/api/v1/models/ticket/${bobs.id}`, { title: 'bob screen' })).status).toBe(200);
    // Nobody picks an owner by sending one.
    const forged = await send('ann', 'POST', '/api/v1/models/ticket', { title: 'ann forged', owner_id: bobs.owner_id });
    expect(forged.status).toBe(400);
  });

  it('cannot be combined with public reading', async () => {
    const res = await send('admin', 'POST', '/api/v1/schema/models', { slug: 'open_notes', label: 'Open', ownerOnly: true, publicRead: true, fields: [{ name: 'title', label: 'Title', type: 'text' }] });
    expect(res.status).toBe(400);
  });

  it('switching it on keeps old records, visible to administrators only until they have an owner', async () => {
    await send('admin', 'POST', '/api/v1/schema/models', { slug: 'memo', label: 'Memos', fields: [{ name: 'title', label: 'Title', type: 'text' }] });
    expect((await send('admin', 'POST', '/api/v1/models/memo', { title: 'old memo' })).status).toBe(201);
    const got = (await (await send('admin', 'GET', '/api/v1/schema/models/memo')).json()) as { data: { model?: { fields: unknown[] }; fields?: unknown[] } };
    const fields = got.data.model?.fields ?? got.data.fields;
    const changed = await send('admin', 'PUT', '/api/v1/schema/models/memo', { slug: 'memo', label: 'Memos', publicRead: false, ownerOnly: true, fields });
    expect(changed.status, await changed.clone().text()).toBe(200);
    const items = ((await (await send('admin', 'GET', '/api/v1/models/memo')).json()) as { data: { items: Rec[] } }).data.items;
    expect(items.map((r) => [r.title, r.owner_id])).toEqual([['old memo', null]]);
  });
});
