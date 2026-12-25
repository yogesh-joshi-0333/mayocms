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

// A cookie-consent plugin: asks Mayo for the banner and loads "tracking" only after the visitor accepted.
const CONSENT_PLUGIN = `
module.exports = {
  register(ctx) {
    ctx.site.render('body:end', (c) => ({
      consentBanner: {
        text: 'We use <b>cookies</b> for stats.',
        acceptLabel: 'Allow',
        declineLabel: 'No thanks',
        policyUrl: '/privacy',
        settingsLabel: 'Cookie settings',
      },
    }));
    ctx.site.render('body:start', (c) => '<p>CHOICE_' + (c.consent || 'none') + '</p>');
  }
};`;

describe('R4a: cookie consent (core cookie, slot consent, banner form)', () => {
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

  /** The banner form as a browser sends it (no JavaScript, no session). */
  const choose = (fields: Record<string, string>, headers: Record<string, string> = { Origin: baseUrl }) =>
    fetch(`${baseUrl}/api/v1/consent`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(fields).toString(),
    });

  // With `no-referrer` browsers send `Origin: null` for the site's own forms, and every visitor's choice was refused.
  it('lets browsers name this site as the origin of its own forms', async () => {
    expect((await fetch(`${baseUrl}/`)).headers.get('referrer-policy')).toBe('same-origin');
  });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-consent-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Consent',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('consent-demo/plugin.json', Buffer.from(JSON.stringify({ slug: 'consent-demo', name: 'Consent demo', version: '1.0.0', entry: 'index.cjs', permissions: ['site:render'] })));
    zip.addFile('consent-demo/index.cjs', Buffer.from(CONSENT_PLUGIN));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'consent-demo.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/consent-demo/toggle', { grantedPermissions: ['site:render'] })).status).toBe(200);
    cookie = ''; // the rest is an anonymous visitor
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows the banner Mayo builds (escaped text, form to the consent route) until the visitor chooses', async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).toContain('<p>CHOICE_none</p>');
    expect(html).toContain('<section class="mayo-consent" aria-label="Cookie consent">');
    expect(html).toContain('<form method="post" action="/api/v1/consent">');
    expect(html).toContain('We use &lt;b&gt;cookies&lt;/b&gt; for stats.');
    expect(html).toContain('<a href="/privacy">Privacy policy</a>');
    expect(html).toContain('<button type="submit" name="choice" value="accepted">Allow</button>');
    expect(html).toContain('<input type="hidden" name="back" value="/" />');
    expect(html).not.toContain('mayo-consent-settings');
  });

  it('stores the choice in an http-only cookie and sends the visitor back to the page', async () => {
    const res = await choose({ choice: 'accepted', back: '/?page=1' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/?page=1');
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/^mayo_consent=accepted;/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
  });

  it('gives plugins the choice and hides the banner, even right after the page was cached without a cookie', async () => {
    const first = await fetch(`${baseUrl}/`);
    await first.text();
    const res = await fetch(`${baseUrl}/`, { headers: { Cookie: 'mayo_consent=accepted' } });
    const html = await res.text();
    expect(html).toContain('<p>CHOICE_accepted</p>');
    expect(html).not.toContain('class="mayo-consent"');
    expect(html).toContain('<form class="mayo-consent-settings" method="post" action="/api/v1/consent">');
    expect(html).toContain('<button type="submit" name="choice" value="reset">Cookie settings</button>');
    // And the cookie-less copy still has the banner.
    expect(await (await fetch(`${baseUrl}/`)).text()).toContain('class="mayo-consent"');
    expect(await (await fetch(`${baseUrl}/`, { headers: { Cookie: 'mayo_consent=declined' } })).text()).toContain('<p>CHOICE_declined</p>');
    // An unknown cookie value counts as no choice.
    expect(await (await fetch(`${baseUrl}/`, { headers: { Cookie: 'mayo_consent=maybe' } })).text()).toContain('<p>CHOICE_none</p>');
  });

  it('refuses a form sent from another site', async () => {
    const res = await choose({ choice: 'accepted', back: '/' }, { Origin: 'https://evil.test' });
    expect(res.status).toBe(403);
    expect(res.headers.get('set-cookie')).toBeNull();
    const ref = await choose({ choice: 'accepted', back: '/' }, { Referer: 'https://evil.test/page' });
    expect(ref.status).toBe(403);
  });

  it('never redirects to another site', async () => {
    for (const back of ['//evil.test/x', 'https://evil.test', '/\\evil.test', 'javascript:alert(1)', '/ok\r\nSet-Cookie: x=1']) {
      const res = await choose({ choice: 'declined', back });
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/');
    }
  });

  it('rejects an unknown choice and lets the visitor reset theirs', async () => {
    expect((await choose({ choice: 'everything', back: '/' })).status).toBe(400);
    const reset = await choose({ choice: 'reset', back: '/' });
    expect(reset.status).toBe(303);
    expect(reset.headers.get('set-cookie') ?? '').toMatch(/^mayo_consent=;.*Expires=Thu, 01 Jan 1970/);
  });
});
