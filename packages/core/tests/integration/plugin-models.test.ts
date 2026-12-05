import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Plugin models (P1-5): tables declared in plugin.json "models" (permission models:own), created at
// activation, owned by the plugin, used through ctx.models; destructive upgrades need confirmation.

const CODE = `module.exports = { register(ctx) { const r = ctx.createRouter(); const A = { auth: 'user' };
  r.post('/tickets', async (q, s) => { try { s.status(201).json(await ctx.models.create('ticket', q.body)); } catch (e) { s.status(400).json({ error: e.message }); } }, A);
  r.get('/tickets', async (q, s) => s.json(await ctx.models.list('ticket', { where: { priority: 'high' } })), A);
  r.get('/sneaky', async (q, s) => { try { await ctx.models.list('users'); s.json({ ok: true }); } catch (e) { s.status(400).json({ error: e.message }); } }, A);
  ctx.mountApiRouter('/', r); } };`;

const PERMS = ['rest:register', 'models:own'];
const V1 = {
  permissions: PERMS,
  models: [
    { slug: 'customer', label: 'Customers', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] },
    {
      slug: 'ticket',
      label: 'Tickets',
      fields: [
        { name: 'subject', label: 'Subject', type: 'text', required: true },
        { name: 'priority', label: 'Priority', type: 'select', options: ['low', 'high'] },
        { name: 'note', label: 'Note', type: 'text' },
        { name: 'customer', label: 'Customer', type: 'belongsTo', target: 'customer' },
      ],
    },
  ],
};

describe('plugin models', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = (manifest: Record<string, unknown>) => {
    const zip = new AdmZip();
    zip.addFile('help-desk/plugin.json', Buffer.from(JSON.stringify({ slug: 'help-desk', name: 'Help desk', version: '1.0.0', entry: 'index.cjs', ...manifest })));
    zip.addFile('help-desk/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'help-desk.zip');
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = (extra: Record<string, unknown> = {}) => send('POST', '/api/v1/plugins/help-desk/toggle', { grantedPermissions: PERMS, ...extra });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-models-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'M', adminUsername: 'admin', adminEmail: 'a@m.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@m.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('refuses models without models:own and relations to models the plugin does not own', async () => {
    expect((await install({ ...V1, permissions: ['rest:register'] })).status).toBe(400);
    const foreign = await install({ ...V1, models: [{ slug: 'x', label: 'X', fields: [{ name: 'u', label: 'U', type: 'belongsTo', target: 'users' }] }] });
    expect(foreign.status).toBe(400);
    expect(await foreign.text()).toContain('own models');
  });

  it('creates the tables at activation and lets the plugin use only its own models', async () => {
    expect((await install(V1)).status).toBe(201);
    expect((await activate()).status).toBe(200);
    expect((await send('POST', '/api/v1/help-desk/tickets', { subject: 'Broken', priority: 'high' })).status).toBe(201);
    expect((await send('POST', '/api/v1/help-desk/tickets', { subject: 'Minor', priority: 'low' })).status).toBe(201);
    const invalid = await send('POST', '/api/v1/help-desk/tickets', { priority: 'urgent' });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain('subject');
    const list = (await (await send('GET', '/api/v1/help-desk/tickets')).json()) as { items: Array<{ subject: string }>; total: number };
    expect(list.total).toBe(1);
    expect(list.items[0]!.subject).toBe('Broken');
    expect((await send('GET', '/api/v1/help-desk/sneaky')).status).toBe(400);
  });

  it('the admin cannot change a plugin-owned model', async () => {
    const res = await send('PUT', '/api/v1/schema/models/help_desk_ticket', { slug: 'help_desk_ticket', label: 'X', fields: [] });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('CODE_OWNED');
  });

  it('an upgrade that drops a field waits for confirmation, then keeps the records', async () => {
    const ticket = V1.models[1]!;
    const v2 = { ...V1, version: '2.0.0', models: [V1.models[0], { ...ticket, fields: ticket.fields.filter((f) => f.name !== 'note') }] };
    expect((await install(v2)).status).toBe(201);
    const blocked = await activate();
    expect(blocked.status).toBe(409);
    expect(await blocked.text()).toContain('DATA_CHANGE_CONFIRMATION');
    expect((await activate({ confirmDataChanges: true })).status).toBe(200);
    const list = (await (await send('GET', '/api/v1/help-desk/tickets')).json()) as { items: Array<Record<string, unknown>> };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty('note');
  });

  it('uninstall keeps the data unless deleteData=true; reinstalling finds the records again', async () => {
    const models = async () => ((await (await send('GET', '/api/v1/schema/models')).json()) as { data: { items: Array<{ slug: string }> } }).data.items.map((m) => m.slug).sort();
    expect((await send('DELETE', '/api/v1/plugins/help-desk')).status).toBe(200);
    expect(await models()).toEqual(['help_desk_customer', 'help_desk_ticket']);
    expect((await install({ ...V1, version: '2.0.0', models: [V1.models[0], { ...V1.models[1]!, fields: V1.models[1]!.fields.filter((f) => f.name !== 'note') }] })).status).toBe(201);
    expect((await activate()).status).toBe(200);
    const list = (await (await send('GET', '/api/v1/help-desk/tickets')).json()) as { total: number };
    expect(list.total).toBe(1);
    const del = await send('DELETE', '/api/v1/plugins/help-desk?deleteData=true');
    expect(del.status).toBe(200);
    expect(((await del.json()) as { data: { deletedModels: string[] } }).data.deletedModels).toEqual(['help_desk_ticket', 'help_desk_customer']);
    expect(await models()).toEqual([]);
  });
});
