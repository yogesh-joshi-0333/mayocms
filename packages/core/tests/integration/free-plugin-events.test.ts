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
import { resolvePluginPage } from '../../src/server/services/plugins/plugin-pages.js';
import { renderShortcodeText } from '../../src/server/services/plugins/shortcodes.js';
import { getPluginData, getPluginPart } from '../../src/server/services/plugins/theme-data.js';

// The free Events Calendar plugin (free-plugins/mayo-events), installed from a ZIP of its folder as a site owner would.
// Pages are read through resolvePluginPage, so this needs no Astro build.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-events');
const SLUG = 'mayo-events';
const MODEL = 'mayo_events_event';
const DAY = 86_400_000;

describe('free plugin: Events Calendar', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const add = async (data: Record<string, unknown>) => {
    const res = await send('POST', `/api/v1/models/${MODEL}`, data);
    expect(res.status, await res.clone().text()).toBe(201);
    const body = (await res.json()) as { id?: string; data?: { id?: string } };
    return String(body.data?.id ?? body.id);
  };
  /** The plugin page as the theme shows it, with its status. */
  const pluginPage = async (path: string) => {
    const found = await resolvePluginPage(new URL(path, baseUrl), null);
    if (found?.kind !== 'page') return { status: 0, html: '' };
    return {
      status: found.status ?? 200,
      html: found.post.contentBlocks.map((b) => String((b.attrs as { html?: unknown }).html ?? '')).join(''),
    };
  };
  /** A UTC time `days` from today at hh:mm (UTC). */
  const at = (days: number, hh: number, mm = 0) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hh, mm) + days * DAY).toISOString();
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-events-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Club', adminUsername: 'admin', adminEmail: 'admin@club.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@club.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    // India is UTC+5:30, so 04:30 UTC shows as 10:00.
    expect((await send('PATCH', '/api/v1/settings', { timezone: 'Asia/Kolkata' })).status).toBe(200);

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
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows nothing until there are events', async () => {
    expect(await renderShortcodeText('[events]')).toBe('');
    expect(await getPluginPart(SLUG, 'upcoming')).toBe('');
    const empty = await pluginPage('/events');
    expect(empty.html).toContain('No events coming up.');
    expect(empty.html).toContain('href="/events/past"');
  });

  it('lists running and coming events in order, in the site time zone, with a page per event and past events apart', async () => {
    const now = Date.now();
    await add({ title: 'Old fair', starts: new Date(now - 10 * DAY).toISOString(), ends: new Date(now - 10 * DAY + 7_200_000).toISOString() });
    await add({ title: 'Long festival', starts: new Date(now - DAY).toISOString(), ends: new Date(now + DAY).toISOString() });
    await add({
      title: 'Pottery class',
      slug: 'pottery-class',
      starts: at(3, 4, 30),
      ends: at(3, 6, 30),
      location: 'Studio <2>',
      description: 'Bring an apron.\n\nClay is <included>.',
      link: 'https://tickets.example.com/pottery',
    });
    const openDay = await add({ title: 'Open day', starts: at(40, 0), all_day: true });

    // Shortcode / block: running first, then coming, never the finished one; escaped.
    const list = (await renderShortcodeText('[events]')) ?? '';
    expect(list.indexOf('Long festival')).toBeLessThan(list.indexOf('Pottery class'));
    expect(list.indexOf('Pottery class')).toBeLessThan(list.indexOf('Open day'));
    expect(list).not.toContain('Old fair');
    expect(list).toMatch(/<h3><a href="\/event\/pottery-class"[^>]*>Pottery class<\/a><\/h3>/);
    expect(list).toContain(`<a href="/event/${openDay}"`);
    expect(list).toContain('Studio &lt;2&gt;');
    // 04:30-06:30 UTC is 10:00-12:00 in Kolkata.
    const pottery = list.slice(list.indexOf('Pottery class'), list.indexOf('Open day'));
    expect(pottery).toMatch(/10:00/);
    expect(pottery).toMatch(/12:00/);
    // All day: no time.
    expect(list.slice(list.indexOf('Open day'))).not.toMatch(/\d{1,2}:\d{2}/);
    expect((await renderShortcodeText('[events limit="1"]'))?.match(/<h3>/g)).toHaveLength(1);

    // /events: month headings, coming events only.
    const events = await pluginPage('/events');
    expect(events.html).toMatch(/<h2>[^<]+<\/h2>/);
    expect(events.html).toContain('Pottery class');
    expect(events.html).not.toContain('Old fair');

    // /events/past: only finished events.
    const past = await pluginPage('/events/past');
    expect(past.html).toContain('Old fair');
    expect(past.html).not.toContain('Long festival');

    // One event by address name or id; unknown -> 404.
    const one = await pluginPage('/event/pottery-class');
    expect(one.status).toBe(200);
    expect(one.html).toContain('<p>Clay is &lt;included&gt;.</p>');
    expect(one.html).toContain('href="https://tickets.example.com/pottery"');
    expect((await pluginPage(`/event/${openDay}`)).html).toContain('All events');
    expect((await pluginPage('/event/no-such-event')).status).toBe(404);

    // Themes: the same list as a part, plain data without record ids or internals.
    expect(await getPluginPart(SLUG, 'upcoming', { limit: 1 })).not.toContain('Pottery');
    const data = (await getPluginData(SLUG, 'upcoming')) as Array<Record<string, unknown>>;
    expect(data.map((e) => e.title)).toEqual(['Long festival', 'Pottery class', 'Open day']);
    expect(data[1]).toMatchObject({ starts: at(3, 4, 30), ends: at(3, 6, 30), allDay: false, location: 'Studio <2>', path: '/event/pottery-class' });
    expect(data[2]).toMatchObject({ allDay: true, ends: null, location: null });
    expect(Object.keys(data[0]!)).not.toContain('id');

    // The past page can be turned off.
    expect((await send('PUT', `/api/v1/plugins/${SLUG}/settings`, { past_page: false })).status).toBe(200);
    expect((await pluginPage('/events/past')).status).toBe(404);
    expect((await pluginPage('/events')).html).not.toContain('/events/past');
  });
});
