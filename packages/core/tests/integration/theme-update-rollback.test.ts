import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function makeZipBuffer(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('Theme update keeps the previous version and can go back to it', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-theme-rollback-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Update Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function upload(slug: string, version: string) {
    const zip = makeZipBuffer({
      [`${slug}/theme.json`]: JSON.stringify({ slug, name: 'Back', version, type: 'template' }),
      [`${slug}/index.html`]: `<!doctype html><html><body><main>v${version}</main></body></html>`,
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 't.zip');
    return fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: form });
  }

  async function versionOf(slug: string): Promise<string | undefined> {
    const res = await fetch(`${baseUrl}/api/v1/themes`, { headers: { Cookie: adminCookie } });
    const body = (await res.json()) as { data: { items: Array<{ slug: string; version: string }> } };
    return body.data.items.find((t) => t.slug === slug)?.version;
  }

  const rollback = (slug: string) =>
    fetch(`${baseUrl}/api/v1/themes/${slug}/rollback`, { method: 'POST', headers: { Cookie: adminCookie } });

  it('a name that is not a plain name finds no theme or plugin, and a cut ZIP is refused in plain words', async () => {
    mkdirSync(join(tempBaseDir, 'data', 'theme-outside', 'found-me'), { recursive: true });
    const headers = { Cookie: adminCookie, Origin: baseUrl };
    for (const path of ['themes/..%2Ftheme-outside/build', 'themes/..%2F..%2F.env/build', 'themes/..%5C..%5Cdata/build', 'plugins/..%2Fx']) {
      const res = await fetch(`${baseUrl}/api/v1/${path}`, { headers });
      expect(res.status, path).toBe(404);
      expect(await res.text()).not.toContain('found-me');
    }
    for (const kind of ['themes', 'plugins']) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(makeZipBuffer({ 'a.txt': 'a' }).subarray(0, 30))], { type: 'application/zip' }), 'cut.zip');
      const res = await fetch(`${baseUrl}/api/v1/${kind}/upload`, { method: 'POST', headers, body: form });
      expect(res.status, kind).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/damaged or incomplete/);
    }
  });

  it('refuses when there is no earlier version', async () => {
    expect((await upload('back-one', '1.0.0')).status).toBe(201);
    expect((await rollback('back-one')).status).toBe(404);
  });

  it('goes back to the version the last update replaced, and forward again', async () => {
    expect((await upload('back-two', '1.0.0')).status).toBe(201);
    expect((await upload('back-two', '2.0.0')).status).toBe(201);
    expect(await versionOf('back-two')).toBe('2.0.0');

    const back = await rollback('back-two');
    expect(back.status).toBe(200);
    expect(await versionOf('back-two')).toBe('1.0.0');
    expect(readFileSync(join(tempBaseDir, 'themes', 'back-two', 'index.html'), 'utf8')).toContain('v1.0.0');

    expect((await rollback('back-two')).status).toBe(200);
    expect(await versionOf('back-two')).toBe('2.0.0');
  });

  it('does not list the kept copy as a theme', async () => {
    const res = await fetch(`${baseUrl}/api/v1/themes`, { headers: { Cookie: adminCookie } });
    const body = (await res.json()) as { data: { items: Array<{ slug: string }> } };
    expect(body.data.items.filter((t) => t.slug === 'back-two')).toHaveLength(1);
  });

  it('refuses a bad slug and the built-in theme', async () => {
    expect((await rollback('default')).status).toBe(404);
    expect((await rollback('..%2Fx')).status).toBeGreaterThanOrEqual(400);
  });
});
