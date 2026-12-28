/**
 * @module testing.ts
 * @description Test kit for plugin authors (`mayocms/testing`, R3). `createTestSite()` starts a
 * throw-away Mayo site (temp folder, SQLite, admin signed in) so a plugin's hooks, routes and
 * shortcodes can be tested with Vitest without a server. See docs "Test your plugin".
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from './app.js';
import { loadEnvConfig } from './config/env.js';
import { closeDatabase } from './db/client.js';
import { DATABASE_URL_NAMES } from './db/database-url.js';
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
  /** Zip a plugin folder and upload it through the real installer (scanner included), without
   *  activating it. Throws with the server's message. */
  uploadPlugin(dir: string): Promise<{ slug: string }>;
  /** Zip a theme folder and upload it through the real installer, without activating it.
   *  `confirmRisk` answers the compiled-theme confirmation on this throw-away site only. */
  uploadTheme(dir: string, opts?: { confirmRisk?: boolean }): Promise<{ slug: string }>;
  /** Zip a plugin folder, upload it through the real installer (scanner included) and activate it
   *  with the permissions of its plugin.json (or `permissions`). Throws with the server's message. */
  installPlugin(dir: string, opts?: { permissions?: string[] }): Promise<{ slug: string }>;
  /** Stop the server, close the database, restore env vars and delete the site folder. */
  close(): Promise<void>;
}

// DATABASE_URL/DATABASE_CLIENT/SITE_URL are cleared for the throw-away site and restored by
// close(): a test (or `mayo plugin:certify`) run inside a real site folder must never reach
// the real database or redirect to the real site.
const ENV_KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'DATABASE_CLIENT', 'SITE_URL', 'MAYO_SETUP_TOKEN', ...DATABASE_URL_NAMES] as const;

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
  for (const name of DATABASE_URL_NAMES) delete process.env[name];
  delete process.env.DATABASE_CLIENT;
  delete process.env.SITE_URL;
  // The setup wizard asks for the one-time setup code; the throw-away site gets its
  // own, presented below. (Without this, createTestSite only worked inside Mayo's
  // own test setup, which sets a fixed code and injects the header.)
  const setupToken = randomBytes(16).toString('hex');
  process.env.MAYO_SETUP_TOKEN = setupToken;
  loadEnvConfig(true);
  resetRateLimiters();
  let server: Server | undefined;
  const restore = (): void => {
    for (const k of ENV_KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    loadEnvConfig(true);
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
    const installed = await fetch(`${url}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url, 'x-mayo-setup-token': setupToken },
      body: JSON.stringify({ siteTitle: opts.siteTitle ?? 'Test site', adminUsername: 'admin', adminEmail: email, adminPassword: password }),
    });
    if (!installed.ok) throw new Error(`setup failed: ${installed.status} ${await installed.text()}`);
    const login = await request('POST', '/api/v1/auth/login', { email, password });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    if (!login.ok || !cookie) throw new Error(`login failed: ${login.status}`);

    const readSlug = (dir: string, kind: 'plugin' | 'theme'): { slug: string; manifest: { permissions?: unknown } } => {
      const manifest = JSON.parse(readFileSync(join(dir, `${kind}.json`), 'utf8')) as { slug?: unknown; permissions?: unknown };
      if (typeof manifest.slug !== 'string') throw new Error(`${join(dir, `${kind}.json`)}: slug missing`);
      return { slug: manifest.slug, manifest };
    };
    const upload = async (dir: string, kind: 'plugin' | 'theme', confirmSha256?: string): Promise<Response> => {
      const { slug } = readSlug(dir, kind);
      const form = new FormData();
      if (confirmSha256) form.append('confirmSha256', confirmSha256);
      form.append('file', new Blob([new Uint8Array(zipPluginFolder(dir, slug))], { type: 'application/zip' }), `${slug}.zip`);
      return fetch(`${url}/api/v1/${kind}s/upload`, { method: 'POST', headers: { Origin: url, Cookie: cookie }, body: form });
    };
    const uploadPlugin = async (dir: string): Promise<{ slug: string }> => {
      const { slug } = readSlug(dir, 'plugin');
      const up = await upload(dir, 'plugin');
      if (!up.ok) throw new Error(`upload of ${slug} failed: ${up.status} ${await up.text()}`);
      return { slug };
    };
    const uploadTheme = async (dir: string, o: { confirmRisk?: boolean } = {}): Promise<{ slug: string }> => {
      const { slug } = readSlug(dir, 'theme');
      let up = await upload(dir, 'theme');
      if (!up.ok && o.confirmRisk) {
        // A compiled theme asks a super-admin to confirm the exact ZIP; on a throw-away
        // site the caller has already decided, so answer with the hash the server named.
        const body = (await up.clone().json().catch(() => null)) as { error?: { code?: string; details?: { sha256?: string } } } | null;
        if (body?.error?.code === 'THEME_NEEDS_CONFIRMATION' && body.error.details?.sha256) {
          up = await upload(dir, 'theme', body.error.details.sha256);
        }
      }
      if (!up.ok) throw new Error(`upload of ${slug} failed: ${up.status} ${await up.text()}`);
      return { slug };
    };
    const installPlugin = async (dir: string, o: { permissions?: string[] } = {}): Promise<{ slug: string }> => {
      const { slug, manifest } = readSlug(dir, 'plugin');
      await uploadPlugin(dir);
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
      uploadPlugin,
      uploadTheme,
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
