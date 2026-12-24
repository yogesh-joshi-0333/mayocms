import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { resolvePluginPage } from '../../src/server/services/plugins/plugin-pages.js';
import { renderPluginForm } from '../../src/server/services/plugins/plugin-forms.js';

// The free Booking plugin (free-plugins/mayo-booking), installed from a ZIP of its folder as a site owner would.
// Pages are read through resolvePluginPage + renderPluginForm, so this needs no Astro build.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-booking');
const SLUG = 'mayo-booking';

describe('free plugin: Booking', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const mails: MailMessage[] = [];

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  /** What a browser sends when a rendered form is submitted; returns where it is sent next. */
  const submit = async (route: string, fields: Record<string, string>) => {
    const res = await fetch(`${baseUrl}/api/v1/${SLUG}/${route}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl },
      body: new URLSearchParams(fields).toString(),
    });
    return res.headers.get('location') ?? `status ${res.status}`;
  };
  /** The plugin page as the theme shows it (sanitised HTML, then the forms Mayo renders). */
  const pluginPage = async (path: string) => {
    const found = await resolvePluginPage(new URL(path, baseUrl), null);
    if (found?.kind !== 'page') return '';
    return found.post.contentBlocks
      .map((b) => (b.type === 'pluginForm' ? renderPluginForm(b.attrs) : String((b.attrs as { html?: unknown }).html ?? '')))
      .join('');
  };
  const day = (offset: number) => {
    const now = new Date();
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + offset * 86_400_000);
    return { iso: d.toISOString().slice(0, 10), name: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]! };
  };
  const list = async () => (await (await send('GET', `/api/v1/${SLUG}/bookings`)).json()) as { items: Array<Record<string, string>>; total: number };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-booking-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      mails.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Salon', adminUsername: 'admin', adminEmail: 'admin@salon.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@salon.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    for (const f of readdirSync(PLUGIN_DIR)) zip.addFile(`${SLUG}/${f}`, readFileSync(join(PLUGIN_DIR, f)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${SLUG}.zip`);
    const upload = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, { grantedPermissions: permissions });
    expect(toggle.status, await toggle.clone().text()).toBe(200);
  });

  afterAll(async () => {
    setMailTransport(null);
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('is closed until the site address is set', async () => {
    expect(await pluginPage('/book')).toContain('Booking opens soon.');
    expect(await submit('request', { service: 'Appointment', date: day(1).iso, time: '09:00', name: 'A', email: 'a@b.test' })).toBe('/book');
    expect(mails).toHaveLength(0);
  });

  it('books free times only, never the same time twice, and lets the visitor cancel by button', async () => {
    const put = await send('PUT', `/api/v1/plugins/${SLUG}/settings`, {
      site_address: 'https://salon.example.com/',
      notify_email: 'owner@salon.test',
      services: 'Haircut, Colour',
      days: 'Mon, Tue, Wed, Thu, Fri, Sat, Sun',
      open_from: '09:00',
      open_until: '10:00',
      slot_minutes: 30,
      days_ahead: 3,
    });
    expect(put.status, await put.clone().text()).toBe(200);
    const tomorrow = day(1);

    // Step 1: service and day lists (tomorrow to 3 days ahead; today and later days are not offered).
    const step1 = await pluginPage('/book');
    expect(step1).toContain(`/api/v1/${SLUG}/pick`);
    expect(step1).toContain('>Colour</option>');
    expect(step1).toContain(`>${tomorrow.iso} (${tomorrow.name})</option>`);
    expect(step1).not.toContain(day(0).iso);
    expect(step1).not.toContain(day(4).iso);
    expect(await submit('pick', { service: 'Massage', date: tomorrow.iso })).toBe('/book?error=1');
    expect(await submit('pick', { service: 'Haircut', date: day(4).iso })).toBe('/book?error=1');
    const step2Url = `/book?service=Haircut&date=${tomorrow.iso}`;
    expect(await submit('pick', { service: 'Haircut', date: `${tomorrow.iso} (${tomorrow.name})` })).toBe(step2Url);

    // Step 2: the free times of that day.
    const step2 = await pluginPage(step2Url);
    expect(step2).toContain(`/api/v1/${SLUG}/request`);
    expect(step2).toContain('<option value="09:00">');
    expect(step2).toContain('<option value="09:30">');
    expect(step2).not.toContain('<option value="10:00">');

    const visitor = { service: 'Haircut', date: tomorrow.iso, name: 'Asha', email: 'asha@visitor.test', message: 'Short, please' };
    expect(await submit('request', { ...visitor, email: 'not an email', time: '09:00' })).toBe(`${step2Url}&error=1`);
    expect(await submit('request', { ...visitor, time: '09:15' })).toBe(`${step2Url}&error=1`);
    expect(await submit('request', { ...visitor, date: day(4).iso, time: '09:00' })).toBe('/book?error=1');
    expect(mails).toHaveLength(0);

    expect(await submit('request', { ...visitor, time: '09:00' })).toBe('/book?sent=1');
    expect(mails.map((m) => m.to)).toEqual(['asha@visitor.test', 'owner@salon.test']);
    expect(mails[1]!.text).toContain('Short, please');
    const token = /https:\/\/salon\.example\.com\/book\/cancel\?token=([a-f0-9]{64})/.exec(mails[0]!.text ?? '')?.[1];
    expect(token).toBeTruthy();

    // A held time is no longer offered and cannot be requested again.
    expect(await pluginPage(step2Url)).not.toContain('<option value="09:00">');
    expect(await submit('request', { ...visitor, email: 'other@visitor.test', time: '09:00' })).toBe(`${step2Url}&taken=1`);

    // Two visitors pressing the button at the same moment: exactly one gets the time (the unique slot field
    // refuses the second one even when both passed the free-time check).
    const race = await Promise.all([
      submit('request', { ...visitor, name: 'Ben', email: 'ben@visitor.test', time: '09:30' }),
      submit('request', { ...visitor, name: 'Cara', email: 'cara@visitor.test', time: '09:30' }),
    ]);
    expect(race.sort()).toEqual(['/book?sent=1', `${step2Url}&taken=1`]);
    expect(await pluginPage(step2Url)).toContain('All times on this day are taken.');

    // Opening the cancel link alone changes nothing; the page asks for a button press.
    const cancelPage = await pluginPage(`/book/cancel?token=${token}`);
    expect(cancelPage).toContain(`/api/v1/${SLUG}/cancel`);
    expect(cancelPage).toContain(token!);
    expect(await submit('cancel', { token: 'f'.repeat(64) })).toBe('/book/cancel?bad=1');
    mails.length = 0;
    expect(await submit('cancel', { token: token! })).toBe('/book/cancel?done=1');
    expect(mails.map((m) => m.to)).toEqual(['owner@salon.test']);
    expect(await submit('cancel', { token: token! })).toBe('/book/cancel?bad=1');
    expect(await pluginPage(step2Url)).toContain('<option value="09:00">');
  });

  it('admins confirm or decline requests (visitor emailed, declined time freed); the list is admin-only and hides link keys', async () => {
    const anonymous = (method: string, path: string) => fetch(`${baseUrl}/api/v1/${SLUG}${path}`, { method, headers: { Origin: baseUrl } });
    expect((await anonymous('GET', '/bookings')).status).toBe(401);
    expect((await anonymous('GET', '/stats')).status).toBe(401);

    const all = await list();
    expect(all.total).toBe(2);
    expect(JSON.stringify(all)).not.toMatch(/token|slot|free:/);
    const active = all.items.find((b) => b.status === 'requested')!;
    expect(active).toMatchObject({ time: '09:30', service: 'Haircut' });
    expect((await anonymous('POST', `/bookings/${active.id}/confirm`)).status).toBe(401);

    mails.length = 0;
    expect((await send('POST', `/api/v1/${SLUG}/bookings/${active.id}/confirm`)).status).toBe(200);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toMatch(/^Booking confirmed: Haircut on .* at 09:30/);
    expect((await send('POST', `/api/v1/${SLUG}/bookings/${active.id}/confirm`)).status).toBe(409);
    expect(await pluginPage(`/book?service=Haircut&date=${day(1).iso}`)).not.toContain('<option value="09:30">');

    expect((await send('POST', `/api/v1/${SLUG}/bookings/${active.id}/decline`)).status).toBe(200);
    expect(mails[1]!.subject).toMatch(/^Booking declined:/);
    expect(await pluginPage(`/book?service=Haircut&date=${day(1).iso}`)).toContain('<option value="09:30">');
    expect((await send('POST', `/api/v1/${SLUG}/bookings/${active.id}/confirm`)).status).toBe(409);
    expect((await send('POST', `/api/v1/${SLUG}/bookings/nope/confirm`)).status).toBe(404);

    const stats = (await (await send('GET', `/api/v1/${SLUG}/stats`)).json()) as Array<{ label: string; value: number }>;
    expect(Object.fromEntries(stats.map((s) => [s.label, s.value]))).toEqual({ 'Waiting for you': 0, Confirmed: 0, Declined: 1, Cancelled: 1 });

    expect((await send('DELETE', `/api/v1/${SLUG}/bookings/${active.id}`)).status).toBe(200);
    expect((await list()).total).toBe(1);
  });
});
