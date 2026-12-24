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
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { listSchedules, runSchedule } from '../../src/server/services/plugins/plugin-schedules.js';
import { runCli } from '../../src/server/cli.js';

// P1-9: schedules, plain-text email (validated, rate limited), admin notices, lifecycle
// activate/deactivate with versions, i18n from languages/*.json, and CLI commands.

const PERMS = ['schedules', 'mail:send', 'admin:notices', 'cli:commands', 'rest:register'];
const code = (v: string) => `module.exports = {
  register(ctx) {
    ctx.schedules.every('digest', '1h', async ({ name }) => { await ctx.mail.send({ to: 'owner@shop.test', subject: ctx.i18n.t('subject', { n: 3 }), text: 'Run ' + name }); });
    ctx.cli.command('hello', ({ args }) => ctx.i18n.t('hello', { who: args[0] || 'nobody' }));
    const r = ctx.createRouter();
    r.post('/mail', async (q, s) => { try { s.json(await ctx.mail.send(q.body)); } catch (e) { s.status(400).json({ error: e.message }); } }, { auth: 'user' });
    ctx.mountApiRouter('/', r);
  },
  async activate(ctx, info) { await ctx.admin.notice('welcome', { text: 'Version ${v} active (was ' + info.previousVersion + ')', tone: 'success' }); },
  async deactivate(ctx) { await ctx.mail.send({ to: 'owner@shop.test', subject: 'Bye', text: 'deactivated' }); },
};`;

describe('plugin schedules, mail, notices, lifecycle, i18n and CLI', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const sent: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const install = (version: string) => {
    const zip = new AdmZip();
    zip.addFile('digest/plugin.json', Buffer.from(JSON.stringify({ slug: 'digest', name: 'Digest', version, entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('digest/index.cjs', Buffer.from(code(version)));
    zip.addFile('digest/languages/en.json', Buffer.from(JSON.stringify({ subject: 'You have {n} new orders', hello: 'Hello {who}!' })));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'digest.zip');
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const activate = () => send('POST', '/api/v1/plugins/digest/toggle', { grantedPermissions: PERMS });
  const notices = async () => ((await (await send('GET', '/api/v1/plugins/notices')).json()) as { data: { items: Array<{ text: string }> } }).data.items;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-p19-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      sent.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'P19', adminUsername: 'admin', adminEmail: 'a@p.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@p.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('activation runs activate(), starts the schedule; a run sends a translated email', async () => {
    expect((await install('1.0.0')).status).toBe(201);
    expect((await activate()).status).toBe(200);
    expect(listSchedules()).toEqual([{ plugin: 'digest', name: 'digest', everyMs: 3_600_000 }]);
    expect((await notices()).map((n) => n.text)).toEqual(['Version 1.0.0 active (was null)']);
    expect(await runSchedule('digest', 'digest')).toBe(true);
    expect(sent.at(-1)).toEqual({ to: 'owner@shop.test', subject: 'You have 3 new orders', text: 'Run digest' });
    // Timer run (scan C8): with two servers, the one whose timer fires just after the other ran skips it.
    const before = sent.length;
    expect(await runSchedule('digest', 'digest', { claim: true })).toBe(false);
    expect(sent.length).toBe(before);
  });

  it('mail takes one address and a one-line subject', async () => {
    expect((await send('POST', '/api/v1/digest/mail', { to: 'a@b.test, c@d.test', subject: 's', text: 't' })).status).toBe(400);
    expect((await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'a\r\nBcc: z@z.test', text: 't' })).status).toBe(400);
    expect((await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'Hi', text: 'Body' })).status).toBe(200);
  });

  it('mail sends sanitised HTML with a plain-text twin', async () => {
    const html = '<h1>Order <b>#7</b></h1><p onclick="x()">Thanks! <a href="https://shop.test/o/7">View order</a></p><script>alert(1)</script><img src="https://t.test/p.gif"><a href="javascript:alert(1)">bad</a>';
    const res = await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'Order', html });
    expect(res.status).toBe(200);
    const last = sent.at(-1);
    expect(last?.html).toBe('<h1>Order #7</h1><p>Thanks! <a href="https://shop.test/o/7" rel="noopener noreferrer">View order</a></p><a>bad</a>');
    expect(last?.text).toBe('Order #7\n\nThanks! View order (https://shop.test/o/7)\n\nbad');
    expect((await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'Empty', html: '<script>x</script><img src="https://t.test/p.gif">' })).status).toBe(400);
    expect((await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'Big', html: 'a'.repeat(100_001) })).status).toBe(400);
    expect((await send('POST', '/api/v1/digest/mail', { to: 'x@y.test', subject: 'None' })).status).toBe(400);
  });

  it('an update passes the previous version; deactivation runs deactivate() and stops schedules and notices', async () => {
    expect((await install('1.1.0')).status).toBe(201);
    expect((await activate()).status).toBe(200);
    expect((await notices()).map((n) => n.text)).toEqual(['Version 1.1.0 active (was 1.0.0)']);
    expect((await send('POST', '/api/v1/plugins/digest/toggle', {})).status).toBe(200);
    expect(sent.at(-1)?.subject).toBe('Bye');
    expect(listSchedules()).toEqual([]);
    expect(await notices()).toEqual([]);
  });

  it('runs plugin CLI commands', async () => {
    expect((await activate()).status).toBe(200);
    expect(await runCli(['plugin:run', 'digest', 'hello', 'Yogi'], { baseDir: siteDir })).toBe('Hello Yogi!');
    await expect(runCli(['plugin:run', 'digest', 'nope'], { baseDir: siteDir })).rejects.toThrow(/no command "nope"/);
  });
});
