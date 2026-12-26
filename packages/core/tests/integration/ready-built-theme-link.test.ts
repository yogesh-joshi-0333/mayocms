import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { activateTheme, installThemeFromZip } from '../../src/server/services/themes/theme-service.js';

const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
let dir: string;
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mayo-ready-built-')); // no folder above it holds mayocms
  process.env.MAYO_SITE_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
  server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const installed = await fetch(`${baseUrl}/api/v1/setup/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      siteTitle: 'Ready', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }),
  });
  expect(installed.ok).toBe(true);
});

afterAll(() => {
  server.closeAllConnections?.();
  server.close();
  closeDatabase();
  if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
  else process.env.MAYO_SITE_DIR = prev.site;
  if (prev.db === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = prev.db;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it('serves a ready-built theme that imports mayocms/theme from a site folder outside the installation', async () => {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'ready', name: 'Ready', version: '1.0.0', type: 'astro-ssr' })));
  zip.addFile('server/entry.mjs', Buffer.from("import { getSite } from 'mayocms/theme';\nexport const handler = (_req, res) => res.end(`theme ${typeof getSite}`);"));
  const { db } = getDatabase(process.env.DATABASE_PATH!);
  await installThemeFromZip(db, zip.toBuffer(), dir, { allowServerCode: true });
  await activateTheme(db, 'ready', dir);

  const findsMayo = () => createRequire(join(dir, 'themes', 'ready', 'server', 'entry.mjs')).resolve('mayocms/theme');
  expect(findsMayo).toThrow();
  const page = await fetch(`${baseUrl}/`);
  expect([page.status, await page.text()]).toEqual([200, 'theme function']);
  // Vitest finds the import by itself, so ask Node, which loads the theme on a real site.
  expect(findsMayo).not.toThrow();
});
