import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
  dir = mkdtempSync(join(tmpdir(), 'mayo-client-link-'));
  process.env.MAYO_SITE_DIR = dir;
  process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
  server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const installed = await fetch(`${baseUrl}/api/v1/setup/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      siteTitle: 'Link', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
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

it.skipIf(process.platform === 'win32')('a compiled theme does not serve a link that leads out of its client folder', async () => {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'linked', name: 'Linked', version: '1.0.0', type: 'astro-ssr' })));
  zip.addFile('server/entry.mjs', Buffer.from("export const handler = (_req, res) => res.end('theme page');"));
  zip.addFile('client/ok.txt', Buffer.from('fine'));
  const { db } = getDatabase(process.env.DATABASE_PATH!);
  await installThemeFromZip(db, zip.toBuffer(), dir, { allowServerCode: true });
  await activateTheme(db, 'linked', dir);

  writeFileSync(join(dir, 'outside-secret.txt'), 'secret-text');
  symlinkSync(join(dir, 'outside-secret.txt'), join(dir, 'themes', 'linked', 'client', 'leak.txt'));

  const ok = await fetch(`${baseUrl}/ok.txt`);
  expect([ok.status, await ok.text()]).toEqual([200, 'fine']);
  const leak = await fetch(`${baseUrl}/leak.txt`);
  expect(await leak.text()).not.toContain('secret-text');
});
