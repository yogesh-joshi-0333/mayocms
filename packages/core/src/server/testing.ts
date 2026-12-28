/**
 * @module testing.ts
 * @description Test kit for plugin authors (`mayocms/testing`, R3, #136). `createTestSite()` starts a
 * throw-away Mayo site (temp folder, SQLite, admin signed in) so a plugin's hooks, routes and
 * shortcodes can be tested with Vitest without a server; `createPluginHarness(dir)` also installs
 * and activates the plugin in the real sandboxed runner. See docs "Test your plugin".
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from './app.js';
import { closeDatabase } from './db/client.js';
import { resetRateLimiters } from './middleware/rate-limit.js';

export interface TestSite {
  /** Base URL, e.g. http://127.0.0.1:53211 */
  readonly url: string;
  /** The throw-away site folder (deleted by close()). */
  readonly siteDir: string;
  /** Fetch a site path as the signed-in admin (JSON body when given; Origin header set for CSRF). */
  request(method: string, path: string, body?: unknown): Promise<Response>;
  /** Fetch a site path signed out. */
  get(path: string): Promise<Response>;
  /** Zip a plugin folder, upload it through the real installer (scanner included) and activate it
   *  with the permissions of its plugin.json (or `permissions`). Throws with the server's message. */
  installPlugin(dir: string, opts?: { permissions?: string[] }): Promise<{ slug: string }>;
  /** Stop the server, close the database, restore env vars and delete the site folder. */
  close(): Promise<void>;
}

const ENV_KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH'] as const;

/** Adds a plugin folder to a ZIP under `<slug>/`; dot files, node_modules and symlinks are left out. */
export function zipPluginFolder(dir: string, slug: string): Buffer {
  const zip = new AdmZip();
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(current, name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(full);
      else if (stat.isFile()) zip.addFile(`${slug}/${relative(dir, full).split(sep).join('/')}`, readFileSync(full));
    }
  };
  walk(dir);
  return zip.toBuffer();
}

export async function createTestSite(opts: { siteTitle?: string } = {}): Promise<TestSite> {
  const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])) as Record<(typeof ENV_KEYS)[number], string | undefined>;
  const siteDir = mkdtempSync(join(tmpdir(), 'mayo-test-site-'));
  process.env.MAYO_SITE_DIR = siteDir;
  process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
  resetRateLimiters();
  let server: Server | undefined;
  const restore = (): void => {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
  try {
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    const listening = app.listen(0, '127.0.0.1');
    server = listening;
    await new Promise<void>((r) => listening.once('listening', () => r()));
    const url = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
    let cookie = '';
    const request = (method: string, path: string, body?: unknown): Promise<Response> =>
      fetch(`${url}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: url, Cookie: cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const email = 'admin@test-site.invalid';
    const password = 'TestSite-Password-1';
    const installed = await request('POST', '/api/v1/setup/install', { siteTitle: opts.siteTitle ?? 'Test site', adminUsername: 'admin', adminEmail: email, adminPassword: password });
    if (!installed.ok) throw new Error(`setup failed: ${installed.status} ${await installed.text()}`);
    const login = await request('POST', '/api/v1/auth/login', { email, password });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    if (!login.ok || !cookie) throw new Error(`login failed: ${login.status}`);

    const installPlugin = async (dir: string, o: { permissions?: string[] } = {}): Promise<{ slug: string }> => {
      const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')) as { slug?: unknown; permissions?: unknown };
      if (typeof manifest.slug !== 'string') throw new Error(`${join(dir, 'plugin.json')}: slug missing`);
      const slug = manifest.slug;
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zipPluginFolder(dir, slug))], { type: 'application/zip' }), `${slug}.zip`);
      const up = await fetch(`${url}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: url, Cookie: cookie }, body: form });
      if (!up.ok) throw new Error(`upload of ${slug} failed: ${up.status} ${await up.text()}`);
      const granted = o.permissions ?? (Array.isArray(manifest.permissions) ? manifest.permissions.filter((p): p is string => typeof p === 'string') : []);
      const on = await request('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: granted });
      if (!on.ok) throw new Error(`activate of ${slug} failed: ${on.status} ${await on.text()}`);
      return { slug };
    };

    return {
      url,
      siteDir,
      request,
      get: (path) => fetch(`${url}${path}`),
      installPlugin,
      close: async () => {
        await new Promise<void>((r) => listening.close(() => r()));
        closeDatabase();
        restore();
        rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      },
    };
  } catch (err) {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    closeDatabase();
    restore();
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw err;
  }
}

export interface PluginHarness extends TestSite {
  /** Slug of the installed plugin. */
  readonly slug: string;
}

/**
 * One call: throw-away site + install and activate the plugin folder through the
 * real installer and sandboxed runner (#136). `permissions` defaults to the
 * manifest list; pass a smaller list to test a permission being denied. When
 * installation or activation is refused the site is closed and deleted before
 * the error is rethrown, so a denied test leaves nothing running.
 */
export async function createPluginHarness(
  dir: string,
  opts: { permissions?: string[]; siteTitle?: string } = {}
): Promise<PluginHarness> {
  const site = await createTestSite({ siteTitle: opts.siteTitle });
  try {
    const { slug } = await site.installPlugin(dir, { permissions: opts.permissions });
    return { ...site, slug };
  } catch (err) {
    await site.close().catch(() => undefined);
    throw err;
  }
}
