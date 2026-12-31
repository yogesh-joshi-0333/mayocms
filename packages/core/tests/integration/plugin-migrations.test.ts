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

// Declarative plugin migration steps (task 135b): run once, in order, through
// the sandboxed migrate() export; destructive steps need an explicit confirm.
const PERMS = ['rest:register', 'storage'];
const code = (failStep = '') => `module.exports = {
  async migrate(ctx, info) {
    const seen = JSON.parse((await ctx.storage.get('steps')) || '[]');
    seen.push(info.stepId);
    await ctx.storage.set('steps', seen);
    if (info.stepId === '${failStep}') throw new Error('step broke');
  },
  register(ctx) { const r = ctx.createRouter();
    r.get('/steps', async (q, s) => s.json(JSON.parse((await ctx.storage.get('steps')) || '[]')), { auth: 'settings:manage' });
    ctx.mountApiRouter('/', r); } };`;

describe('declarative plugin migration steps', () => {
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
  const upload = async (version: string, migrations: unknown, failStep = '') => {
    const zip = new AdmZip();
    zip.addFile('mig/plugin.json', Buffer.from(JSON.stringify({ slug: 'mig', name: 'Mig', version, entry: 'index.cjs', permissions: PERMS, migrations })));
    zip.addFile('mig/index.cjs', Buffer.from(code(failStep)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'mig.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
  };
  const toggle = async (extra: Record<string, unknown> = {}) => {
    const res = await send('POST', '/api/v1/plugins/mig/toggle', { grantedPermissions: PERMS, ...extra });
    return { status: res.status, body: (await res.json()) as { data?: { warning?: string }; error?: { code?: string; message?: string } } };
  };
  const steps = async () => (await (await send('GET', '/api/v1/mig/steps')).json()) as string[];

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-mig-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'M', adminUsername: 'admin', adminEmail: 'a@m.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] as string;
    expect(cookie).toContain('mayo_session');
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

  it('runs steps once in order, gates destructive steps, and resumes after a failure', async () => {
    await upload('1.0.0', [{ id: 'seed-defaults', description: 'Seed defaults' }]);
    expect((await toggle()).status).toBe(200);
    expect(await steps()).toEqual(['seed-defaults']);

    // Off and on again: the recorded step does not run twice.
    expect((await toggle()).status).toBe(200);
    expect((await toggle()).status).toBe(200);
    expect(await steps()).toEqual(['seed-defaults']);

    // A new destructive step refuses activation until confirmed by name.
    await upload('2.0.0', [
      { id: 'seed-defaults', description: 'Seed defaults' },
      { id: 'drop-legacy', description: 'Drop legacy rows', destructive: true },
    ]);
    const refused = await toggle();
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('PLUGIN_MIGRATION_CONFIRM_REQUIRED');
    expect(refused.body.error?.message).toContain('drop-legacy');
    expect((await toggle({ confirmMigrations: true })).status).toBe(200);
    expect(await steps()).toEqual(['seed-defaults', 'drop-legacy']);

    // A failing step is not recorded; the fixed release resumes at that step only.
    const v3 = [
      { id: 'seed-defaults', description: 'Seed defaults' },
      { id: 'drop-legacy', description: 'Drop legacy rows', destructive: true },
      { id: 'backfill', description: 'Backfill titles' },
    ];
    await upload('3.0.0', v3, 'backfill');
    const failed = await toggle({ confirmMigrations: true });
    expect(failed.status).toBe(200);
    expect(failed.body.data?.warning).toContain('backfill');
    await upload('3.0.1', v3);
    expect((await toggle({ confirmMigrations: true })).status).toBe(200);
    expect(await steps()).toEqual(['seed-defaults', 'drop-legacy', 'backfill', 'backfill']);

    // The plugins list shows the ledger state.
    const list = (await (await send('GET', '/api/v1/plugins')).json()) as {
      data: { items: Array<{ slug: string; migrations: Array<{ id: string; applied: boolean }> }> };
    };
    const mig = list.data.items.find((p) => p.slug === 'mig');
    expect(mig?.migrations.map((m) => [m.id, m.applied])).toEqual([
      ['seed-defaults', true],
      ['drop-legacy', true],
      ['backfill', true],
    ]);
  });
});
