import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { getSiteDir, PACKAGE_DIR } from '../../src/server/config/paths.js';
import { closeDatabase } from '../../src/server/db/client.js';

describe('PACKAGE_DIR & MAYO_SITE_DIR isolation', () => {
  let externalSiteDir: string;
  let server: Server | undefined;
  let baseUrl: string;
  const prevSiteDir = process.env.MAYO_SITE_DIR;
  const prevBaseDir = process.env.ASTROPRESS_BASE_DIR;
  const prevDbPath = process.env.DATABASE_PATH;
  const prevUploadsDir = process.env.UPLOADS_DIR;

  beforeAll(async () => {
    externalSiteDir = mkdtempSync(join(tmpdir(), 'mayo-external-site-'));
    delete process.env.ASTROPRESS_BASE_DIR;
    delete process.env.DATABASE_PATH;
    delete process.env.UPLOADS_DIR;
    process.env.MAYO_SITE_DIR = externalSiteDir;

    closeDatabase();
    loadEnvConfig(true);

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeDatabase();
    if (prevSiteDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevSiteDir;
    if (prevBaseDir === undefined) delete process.env.ASTROPRESS_BASE_DIR;
    else process.env.ASTROPRESS_BASE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = prevUploadsDir;
    rmSync(externalSiteDir, { recursive: true, force: true });
  });

  it('stores DB and lockfile in MAYO_SITE_DIR outside the repo while serving dist/default theme from PACKAGE_DIR', async () => {
    expect(getSiteDir()).toBe(externalSiteDir);
    expect(externalSiteDir.startsWith(PACKAGE_DIR)).toBe(false);

    const installRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'External Site Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });
    expect(installRes.status).toBe(200);

    expect(existsSync(join(externalSiteDir, 'data', 'astro-press.db'))).toBe(true);
    expect(existsSync(join(externalSiteDir, 'data', 'installed.lock'))).toBe(true);

    const homeRes = await fetch(`${baseUrl}/`);
    expect(homeRes.status).toBe(200);
    const html = await homeRes.text();
    expect(html).toContain('External Site Test');
  });
});
