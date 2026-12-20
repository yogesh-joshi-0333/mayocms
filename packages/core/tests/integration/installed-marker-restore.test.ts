/**
 * "Installed" is recorded in a file, but the real record is the database. If the file is lost (a host that wipes its
 * disk on every start) while the database still holds the site, the setup wizard must not open again.
 */
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('the installed marker comes back from the database', () => {
  let siteDir: string;
  let server: Server | undefined;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, token: process.env.MAYO_SETUP_TOKEN };

  const start = async () => {
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server!.once('listening', () => r()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const stop = async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    closeDatabase();
    await new Promise((r) => setTimeout(r, 50));
  };

  beforeEach(() => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-marker-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SETUP_TOKEN = 'TEST-CODE-0000-1111';
  });

  afterEach(async () => {
    await stop();
    for (const [key, value] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SETUP_TOKEN', prev.token]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps setup locked after the marker file is lost', async () => {
    let baseUrl = await start();
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': 'TEST-CODE-0000-1111' },
      body: JSON.stringify({ siteTitle: 'Marker', adminUsername: 'owner', adminEmail: 'owner@marker.test', adminPassword: 'Password123' }),
    });
    expect(install.status).toBe(200);
    const lock = join(siteDir, 'data', 'installed.lock');
    expect(existsSync(lock)).toBe(true);

    await stop();
    rmSync(lock); // the disk was wiped, the database was not

    baseUrl = await start();
    expect(existsSync(lock)).toBe(true);
    expect(JSON.parse(readFileSync(lock, 'utf8'))).toMatchObject({ restoredFromDatabase: true });
    const again = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': 'TEST-CODE-0000-1111' },
      body: JSON.stringify({ siteTitle: 'Second', adminUsername: 'intruder', adminEmail: 'x@marker.test', adminPassword: 'Password123' }),
    });
    expect(again.status).toBe(403);
  });

  it('leaves a brand-new site alone: no marker, no empty database', async () => {
    await start();
    expect(existsSync(join(siteDir, 'data', 'installed.lock'))).toBe(false);
    expect(existsSync(join(siteDir, 'data', 'mayo.db'))).toBe(false);
  });
});
