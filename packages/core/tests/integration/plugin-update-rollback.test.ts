import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

describe('Plugin update keeps previous version, flags new permissions, rolls back', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-update-'));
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

  async function upload(version: string, permissions: string[], slug = 'upd-test') {
    const zip = makeZipBuffer({
      [`${slug}/plugin.json`]: JSON.stringify({ slug, name: 'Upd', version, entry: 'index.cjs', permissions }),
      [`${slug}/index.cjs`]: 'module.exports = { register() {} };',
    });
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'u.zip');
    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Cookie: adminCookie }, body: form });
    return { status: res.status, body: (await res.json()) as { data?: { plugin: { version: string; isActive: boolean }; previousVersion: string | null; permissionsAdded: string[] } } };
  }

  it('rejects non-semver versions', async () => {
    expect((await upload('latest', [], 'bad-ver')).status).toBe(400);
  });

  it('update keeps the previous version, flags added permissions and stays inactive; rollback restores it', async () => {
    const first = await upload('1.0.0', ['posts:read']);
    expect(first.status).toBe(201);
    expect(first.body.data?.previousVersion).toBeNull();
    // No previous version yet.
    const none = await fetch(`${baseUrl}/api/v1/plugins/upd-test/rollback`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(none.status).toBe(404);

    const second = await upload('1.1.0', ['posts:read', 'options:own']);
    expect(second.status).toBe(201);
    expect(second.body.data?.previousVersion).toBe('1.0.0');
    expect(second.body.data?.permissionsAdded).toEqual(['options:own']);
    expect(second.body.data?.plugin.isActive).toBe(false);

    const rb = await fetch(`${baseUrl}/api/v1/plugins/upd-test/rollback`, { method: 'POST', headers: { Cookie: adminCookie } });
    expect(rb.status).toBe(200);
    const rbBody = (await rb.json()) as { data: { plugin: { version: string; isActive: boolean }; previousVersion: string } };
    expect(rbBody.data.plugin.version).toBe('1.0.0');
    expect(rbBody.data.plugin.isActive).toBe(false);
    // Rolling back is itself reversible.
    expect(rbBody.data.previousVersion).toBe('1.1.0');
    const manifest = JSON.parse(readFileSync(join(tempBaseDir, 'plugins', 'upd-test', 'plugin.json'), 'utf8'));
    expect(manifest.version).toBe('1.0.0');
  });

  it('rollback requires auth', async () => {
    const res = await fetch(`${baseUrl}/api/v1/plugins/upd-test/rollback`, { method: 'POST' });
    expect([401, 403]).toContain(res.status);
  });
});
