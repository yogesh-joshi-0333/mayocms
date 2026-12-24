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

// The free Cookie Consent plugin (free-plugins/mayo-cookie-consent), installed from a ZIP of its folder as a site
// owner would. It asks Mayo for the core cookie banner (TASKS R4a) with the owner's texts.
const PLUGIN_DIR = resolve(import.meta.dirname, '..', '..', '..', '..', 'free-plugins', 'mayo-cookie-consent');
const SLUG = 'mayo-cookie-consent';

describe('free plugin: Cookie Consent', () => {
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
  /** A public page as an anonymous visitor sees it. */
  const page = async (consent?: string) =>
    (await fetch(`${baseUrl}/`, { headers: consent ? { Cookie: `mayo_consent=${consent}` } : {} })).text();
  const saveSettings = async (values: Record<string, string>) => {
    const res = await send('PUT', `/api/v1/plugins/${SLUG}/settings`, values);
    expect(res.status, await res.clone().text()).toBe(200);
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-cookie-consent-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'Blog', adminUsername: 'admin', adminEmail: 'admin@blog.test', adminPassword: 'Password123' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin@blog.test', password: 'Password123' });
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
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows the notice with the default texts at the end of the page until the visitor chooses', async () => {
    const html = await page();
    expect(html).toContain('<section class="mayo-consent" aria-label="Cookie consent">');
    expect(html).toContain('We use cookies to see how the site is used. You can accept or decline them.');
    expect(html).toContain('<a href="/privacy">Privacy policy</a>');
    expect(html).toContain('<button type="submit" name="choice" value="accepted">Accept</button>');
    expect(html).toContain('<button type="submit" name="choice" value="declined">Decline</button>');
    // At the bottom: after the page's main content.
    expect(html.indexOf('class="mayo-consent"')).toBeGreaterThan(html.indexOf('</main>'));

    for (const choice of ['accepted', 'declined']) {
      const after = await page(choice);
      expect(after).not.toContain('class="mayo-consent"');
      expect(after).toContain('<button type="submit" name="choice" value="reset">Cookie settings</button>');
    }
  });

  it("uses the owner's texts (escaped), can move to the top and can drop the policy link and settings button", async () => {
    await saveSettings({
      text: 'Cookies <script>alert(1)</script> help us.',
      accept_label: 'OK',
      decline_label: 'No',
      policy_url: 'javascript:alert(1)',
      policy_label: 'Read more',
      settings_label: '',
      position: 'top',
    });
    const html = await page();
    expect(html).toContain('Cookies &lt;script&gt;alert(1)&lt;/script&gt; help us.');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('value="accepted">OK</button>');
    expect(html).toContain('value="declined">No</button>');
    expect(html).not.toContain('Read more');
    expect(html).not.toContain('javascript:');
    expect(html.indexOf('class="mayo-consent"')).toBeLessThan(html.indexOf('<main'));
    expect(html.match(/class="mayo-consent"/g)).toHaveLength(1);
    expect(await page('accepted')).not.toContain('mayo-consent');

    await saveSettings({ policy_url: 'https://example.com/privacy', position: 'bottom' });
    const bottom = await page();
    expect(bottom).toContain('<a href="https://example.com/privacy">Read more</a>');
    expect(bottom.indexOf('class="mayo-consent"')).toBeGreaterThan(bottom.indexOf('</main>'));
  });

  it('shows nothing once the plugin is turned off', async () => {
    const toggle = await send('POST', `/api/v1/plugins/${SLUG}/toggle`, {});
    expect(toggle.status, await toggle.clone().text()).toBe(200);
    expect(await page()).not.toContain('mayo-consent');
  });
});
