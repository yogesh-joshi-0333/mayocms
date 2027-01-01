import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Security follow-up F5: a successful login must not hand an address a fresh budget of password guesses.
describe('login attempts per address', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let adminCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const login = (email: string, password: string) =>
    fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email, password }) });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-login-limit-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'L', adminUsername: 'owner', adminEmail: 'owner@l.test', adminPassword: 'Password123' }),
    });
    adminCookie = ((await login('owner', 'Password123')).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    resetLoginRateLimits();
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`${baseUrl}/api/v1/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: adminCookie },
        body: JSON.stringify({ username: `user${i}`, email: `user${i}@l.test`, displayName: `User ${i}`, password: 'Password123!', roleId: 'subscriber' }),
      });
      expect(res.status).toBe(201);
    }
    resetLoginRateLimits();
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('keeps counting wrong guesses from one address even when its own account signs in between', async () => {
    // Three wrong guesses against other people, then the attacker's own successful login, over and over.
    let blocked = false;
    let wrongGuesses = 0;
    for (let round = 0; round < 15 && !blocked; round++) {
      for (let k = 0; k < 3 && !blocked; k++) {
        const res = await login(`user${round * 3 + k + 1}`, 'guess-wrong-1');
        wrongGuesses++;
        if (res.status === 429) {
          blocked = true;
          expect(res.headers.get('retry-after')).toBe('900');
        }
      }
      if (!blocked) await login('user0', 'Password123!'); // the attacker's own account
    }
    expect(blocked, `no limit after ${wrongGuesses} wrong guesses from one address`).toBe(true);
    expect(wrongGuesses).toBeLessThan(45);
  }, 120_000);

  it('still lets a normal person sign in a few times without being blocked', async () => {
    resetLoginRateLimits();
    for (let i = 0; i < 6; i++) expect((await login('user0', 'Password123!')).status, `sign-in ${i + 1}`).toBe(200);
  });
});
