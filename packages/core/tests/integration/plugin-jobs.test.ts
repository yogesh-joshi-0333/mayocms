import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { listJobs, runDueJobs } from '../../src/server/services/plugins/plugin-schedules.js';

// R2 item 6: one-off plugin jobs (ctx.schedules.on / at / cancel) for renewals, drip content and
// abandoned-cart mail: stored, run once when due, retried when the handler throws, dropped with the plugin.

const PERMS = ['schedules', 'mail:send', 'rest:register'];
const CODE = `let flaky = 0;
module.exports = {
  register(ctx) {
    ctx.schedules.on('remind', async ({ data, attempt }) => { await ctx.mail.send({ to: data.to, subject: 'Your cart', text: 'try ' + attempt }); });
    ctx.schedules.on('flaky', async () => { flaky += 1; if (flaky === 1) throw new Error('gateway down'); });
    const r = ctx.createRouter();
    r.post('/queue', async (q, s) => {
      try { s.json(await ctx.schedules.at(q.body.name, q.body.when, q.body.data)); } catch (e) { s.status(400).json({ error: e.message }); }
    }, { auth: 'user' });
    r.post('/cancel', async (q, s) => { s.json({ ok: await ctx.schedules.cancel(q.body.id) }); }, { auth: 'user' });
    ctx.mountApiRouter('/', r);
  },
};`;

describe('plugin one-off jobs', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const sent: MailMessage[] = [];
  let slowStarted = false;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const queue = async (body: unknown) => {
    const res = await send('POST', '/api/v1/carts/queue', body);
    return { status: res.status, body: (await res.json()) as { id?: string; runAt?: string; error?: string } };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-jobs-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      if (m.to === 'slow@shop.test') {
        slowStarted = true;
        await new Promise((r) => setTimeout(r, 400));
      }
      sent.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Jobs', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('carts/plugin.json', Buffer.from(JSON.stringify({ slug: 'carts', name: 'Carts', version: '1.0.0', entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('carts/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'carts.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/carts/toggle', { grantedPermissions: PERMS })).status).toBe(200);
  });

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('runs a due job once with its data, then forgets it; a future job waits', async () => {
    const due = await queue({ name: 'remind', when: Date.now(), data: { to: 'shopper@shop.test' } });
    expect(due.status).toBe(200);
    expect(due.body.id).toMatch(/^[0-9a-f-]{36}$/);
    const later = await queue({ name: 'remind', when: new Date(Date.now() + 3_600_000).toISOString(), data: { to: 'later@shop.test' } });
    expect((await listJobs('carts')).map((j) => j.id)).toEqual([due.body.id, later.body.id]);
    expect(await runDueJobs()).toBe(1);
    expect(sent.at(-1)).toEqual({ to: 'shopper@shop.test', subject: 'Your cart', text: 'try 1' });
    expect(await runDueJobs()).toBe(0);
    expect((await listJobs('carts')).map((j) => j.id)).toEqual([later.body.id]);
    expect(await runDueJobs(Date.now() + 3_700_000)).toBe(1);
    expect(sent.at(-1)?.to).toBe('later@shop.test');
  });

  it('a job that throws is kept and retried later', async () => {
    await queue({ name: 'flaky', when: Date.now() });
    expect(await runDueJobs()).toBe(0);
    const [job] = await listJobs('carts');
    expect(job?.attempts).toBe(1);
    expect(Date.parse(job!.runAt)).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(await runDueJobs()).toBe(0);
    expect(await runDueJobs(Date.now() + 6 * 60_000)).toBe(1);
    expect(await listJobs('carts')).toEqual([]);
  });

  it('a job another server is already running is not run again (scan C8)', async () => {
    await queue({ name: 'remind', when: Date.now(), data: { to: 'slow@shop.test' } });
    const first = runDueJobs();
    await vi.waitFor(() => expect(slowStarted).toBe(true));
    // A second server shares the database but not this process's memory.
    (globalThis as unknown as Record<string, { busy: Set<string> }>).__mayo_plugin_jobs__!.busy.clear();
    expect(await runDueJobs()).toBe(0);
    expect(await first).toBe(1);
    expect(sent.filter((m) => m.to === 'slow@shop.test')).toHaveLength(1);
    expect(await listJobs('carts')).toEqual([]);
  });

  it('cancel removes a pending job; bad input is refused', async () => {
    const { body } = await queue({ name: 'remind', when: Date.now() + 60_000, data: {} });
    expect(await (await send('POST', '/api/v1/carts/cancel', { id: body.id })).json()).toEqual({ ok: true });
    expect(await (await send('POST', '/api/v1/carts/cancel', { id: body.id })).json()).toEqual({ ok: false });
    expect((await queue({ name: 'Bad Name', when: Date.now() })).status).toBe(400);
    expect((await queue({ name: 'remind', when: 'not a date' })).status).toBe(400);
    expect((await queue({ name: 'remind', when: Date.now() + 400 * 86_400_000 })).status).toBe(400);
    expect((await queue({ name: 'remind', when: Date.now(), data: 'x'.repeat(9000) })).body.error).toMatch(/larger than/);
    expect(await listJobs('carts')).toEqual([]);
  });

  it('jobs wait while the plugin is off and are dropped when it is deleted', async () => {
    await queue({ name: 'remind', when: Date.now(), data: { to: 'off@shop.test' } });
    expect((await send('POST', '/api/v1/plugins/carts/toggle', {})).status).toBe(200);
    expect(await runDueJobs()).toBe(0);
    expect(await listJobs('carts')).toHaveLength(1);
    expect((await send('DELETE', '/api/v1/plugins/carts')).status).toBe(200);
    expect(await listJobs()).toEqual([]);
  });
});
