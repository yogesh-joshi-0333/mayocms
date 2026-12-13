import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Apps built on Mayo write their own records from controllers and react to them in plugins.
const PERMS = ['rest:register', 'hooks:record_created', 'hooks:record_updated', 'hooks:record_deleted'];
const PLUGIN = `const seen = []; module.exports = { register(ctx) {
  for (const h of ['record_created', 'record_updated', 'record_deleted']) ctx.hooks.on(h, (p) => { seen.push([h, p.model, p.id, p.ownerId]); });
  const r = ctx.createRouter(); r.get('/seen', (q, s) => s.json(seen), { auth: 'settings:manage' }); ctx.mountApiRouter('/', r); } };`;
const ROUTES = `export default [ { method: 'POST', path: '/order', controller: 'Order.place' } ];`;
const CONTROLLER = `export default {
  async place(ctx) {
    try {
      const made = await ctx.models.create('order_item', { title: ctx.body.title });
      const changed = await ctx.models.update('order_item', made.id, { title: made.title + ' (paid)' });
      if (ctx.body.cancel) await ctx.models.delete('order_item', made.id);
      ctx.json({ id: made.id, title: changed.title });
    } catch (err) {
      ctx.json({ error: err.message }, err.httpStatus || 500);
    }
  },
};`;

describe('record events and controller writes', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  let adminId = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, signedIn = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(signedIn ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const seen = async () => (await (await send('GET', '/api/v1/watch/seen')).json()) as Array<[string, string, string, string | null]>;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-events-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    mkdirSync(join(siteDir, 'controllers'), { recursive: true });
    writeFileSync(join(siteDir, 'routes.mjs'), ROUTES);
    writeFileSync(join(siteDir, 'controllers', 'Order.mjs'), CONTROLLER);
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'E', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123' }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'a@e.test', password: 'Password123' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    adminId = ((await login.json()) as { data: { user: { id: string } } }).data.user.id;
    const model = await send('POST', '/api/v1/schema/models', { slug: 'order_item', label: 'Orders', ownerOnly: true, fields: [{ name: 'title', label: 'Title', type: 'text', required: true }] });
    expect(model.status, await model.clone().text()).toBe(201);

    const zip = new AdmZip();
    zip.addFile('watch/plugin.json', Buffer.from(JSON.stringify({ slug: 'watch', name: 'Watch', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('watch/index.cjs', Buffer.from(PLUGIN));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'watch.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    const on = await send('POST', '/api/v1/plugins/watch/toggle', { grantedPermissions: PERMS });
    expect(on.status, await on.clone().text()).toBe(200);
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

  it('a controller creates, changes and deletes records, and a plugin hears each step', async () => {
    const res = await send('POST', '/order', { title: 'Lamp', cancel: true });
    expect(res.status, await res.clone().text()).toBe(200);
    const { id, title } = (await res.json()) as { id: string; title: string };
    expect(title).toBe('Lamp (paid)');
    let events: Awaited<ReturnType<typeof seen>> = [];
    for (let i = 0; i < 50 && events.length < 3; i++) {
      await new Promise((r) => setTimeout(r, 100));
      events = await seen();
    }
    expect(events).toEqual([
      ['record_created', 'order_item', id, adminId],
      ['record_updated', 'order_item', id, adminId],
      ['record_deleted', 'order_item', id, adminId],
    ]);
  });

  it('a visitor who is not allowed to write is refused', async () => {
    const res = await send('POST', '/order', { title: 'Nope' }, false);
    expect(res.status).toBe(403);
  });
});
