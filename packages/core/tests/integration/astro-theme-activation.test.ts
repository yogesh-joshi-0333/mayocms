import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

function themeZip(slug: string, files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [path, body] of Object.entries(files)) zip.addFile(`${slug}/${path}`, Buffer.from(body));
  return zip.toBuffer();
}

describe('Astro theme activation', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let adminCookie = '';
  let editorCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, cookie = adminCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const upload = async (slug: string, files: Record<string, string>, cookie = adminCookie) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(themeZip(slug, files))], { type: 'application/zip' }), `${slug}.zip`);
    return fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Origin: baseUrl, Cookie: cookie },
      body: form,
    });
  };

  beforeAll(async () => {
    siteDir = join(repoRoot, 'site', `astro-activation-${Date.now()}`);
    rmSync(siteDir, { recursive: true, force: true });
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Themes',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
    });
    if (!install.ok) throw new Error(await install.text());
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    adminCookie = (login.headers.getSetCookie?.()[0] ?? '').split(';')[0] ?? '';
    const editor = await send('POST', '/api/v1/users', {
      username: 'editor1',
      email: 'editor1@example.com',
      displayName: 'Editor',
      password: 'Password123!',
      roleId: 'editor',
    });
    if (!editor.ok) throw new Error(await editor.text());
    const editorLogin = await send('POST', '/api/v1/auth/login', { email: 'editor1', password: 'Password123!' }, '');
    editorCookie = (editorLogin.headers.getSetCookie?.()[0] ?? '').split(';')[0] ?? '';
  }, 60_000);

  afterAll(() => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    if (siteDir) rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const okFiles = {
    'theme.json': JSON.stringify({ slug: 'ok-theme', name: 'OK', version: '1.0.0', type: 'astro' }),
    'pages/index.astro': `---\nimport { getSite } from 'mayocms/theme';\nconst site = await getSite();\n---\n<h1>OK {site.title}</h1>\n`,
  };

  it(
    'gates upload, builds on activate, keeps the previous theme when a build fails, and locks rebuilds',
    async () => {
      const editorUpload = await upload('ok-theme', okFiles, editorCookie);
      expect(editorUpload.status).toBe(403);
      const adminUpload = await upload('ok-theme', okFiles);
      expect(adminUpload.status).toBe(201);

      const empty = await upload('empty-theme', {
        'theme.json': JSON.stringify({ slug: 'empty-theme', name: 'Empty', version: '1.0.0', type: 'astro' }),
        'README.md': 'no pages\n',
      });
      expect(empty.status).toBe(400);
      expect(((await empty.json()) as { error: { code: string } }).error.code).toBe('INVALID_THEME_PACKAGE');

      const activate = await send('POST', '/api/v1/themes/ok-theme/activate');
      expect(activate.status).toBe(200);
      const home = await fetch(`${baseUrl}/`);
      expect(await home.text()).toContain('OK Themes');
      const post = await fetch(`${baseUrl}/post/hello-world`);
      expect(post.headers.get('x-mayo-template')).toBeTruthy();

      const badUpload = await upload('bad-import', {
        'theme.json': JSON.stringify({ slug: 'bad-import', name: 'Bad', version: '1.0.0', type: 'astro' }),
        'pages/index.astro': `---\nimport fs from 'node:fs';\nconst exists = fs.existsSync('.');\n---\n<p>{exists}</p>\n`,
      });
      expect(badUpload.status, await badUpload.clone().text()).toBe(201);
      const badActivate = await send('POST', '/api/v1/themes/bad-import/activate');
      expect(badActivate.status).toBe(422);
      expect(await (await fetch(`${baseUrl}/`)).text()).toContain('OK Themes');
      const status = (await (await send('GET', '/api/v1/themes/bad-import/build')).json()) as {
        data: { lastError: string | null };
      };
      expect(status.data.lastError).toContain('node:fs');

      const [first, second] = await Promise.all([
        send('POST', '/api/v1/themes/ok-theme/rebuild'),
        send('POST', '/api/v1/themes/ok-theme/rebuild'),
      ]);
      expect([first.status, second.status].sort()).toEqual([200, 409]);
    },
    300_000
  );
});
