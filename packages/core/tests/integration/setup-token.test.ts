/**
 * Before install, whoever reaches the server first could run /setup and become super-admin (Mayo listens on all
 * addresses by default). Setup now needs the one-time code Mayo writes to data/setup-token and prints at start,
 * and two installs at once cannot both run.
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

const install = { siteTitle: 'Token', adminUsername: 'owner', adminEmail: 'owner@token.test', adminPassword: 'Password123' };

describe('setup needs the one-time setup code', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, token: process.env.MAYO_SETUP_TOKEN };

  const post = (path: string, body: unknown, token?: string) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token === undefined ? {} : { 'X-Mayo-Setup-Token': token }) },
      body: JSON.stringify(body),
    });

  beforeEach(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-setup-token-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    delete process.env.MAYO_SETUP_TOKEN; // the code from data/setup-token, as on a real site
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    server?.close();
    closeDatabase();
    for (const [key, value] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SETUP_TOKEN', prev.token]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses install without the code or with a wrong one, and installs with it', async () => {
    const file = join(siteDir, 'data', 'setup-token');
    expect(existsSync(file)).toBe(true);
    const code = readFileSync(file, 'utf8').trim();
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);

    for (const token of [undefined, '', 'AAAA-BBBB-CCCC-DDDD']) {
      const res = await post('/api/v1/setup/install', install, token);
      expect(res.status, String(token)).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('SETUP_TOKEN_INVALID');
    }
    expect((await post('/api/v1/setup/test-db', { databaseType: 'sqlite' })).status).toBe(403);
    expect((await post('/api/v1/setup/check-code', {}, 'AAAA-BBBB-CCCC-DDDD')).status).toBe(403);
    expect((await post('/api/v1/setup/check-code', {}, code)).status).toBe(200);
    expect(existsSync(join(siteDir, 'data', 'installed.lock'))).toBe(false);

    // Spaces and lower case are fine (people type it).
    const ok = await post('/api/v1/setup/install', install, ` ${code.toLowerCase()} `);
    expect(ok.status).toBe(200);
    expect(existsSync(file)).toBe(false);
    expect((await post('/api/v1/auth/login', { email: 'owner', password: 'Password123' })).status).toBe(200);
  });

  it('lets only one of two simultaneous installs run', async () => {
    const code = readFileSync(join(siteDir, 'data', 'setup-token'), 'utf8').trim();
    const [a, b] = await Promise.all([
      post('/api/v1/setup/install', install, code),
      post('/api/v1/setup/install', { ...install, adminUsername: 'intruder', adminEmail: 'intruder@token.test' }, code),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const owner = await post('/api/v1/auth/login', { email: 'owner', password: 'Password123' });
    const intruder = await post('/api/v1/auth/login', { email: 'intruder', password: 'Password123' });
    expect([owner.status, intruder.status].filter((s) => s === 200)).toHaveLength(1);
  });
});
