import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';

// Scan C7: a failed PostgreSQL install must not leave the server database selected for the next (SQLite) try.
describe('setup: SQLite after a failed server database install', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  const saved: Record<string, string | undefined> = {};
  const keys = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'DATABASE_CLIENT', 'DATABASE_URL', 'MAYO_EXPERIMENTAL_POSTGRES'];

  beforeAll(async () => {
    for (const key of keys) saved[key] = process.env[key];
    delete process.env.DATABASE_CLIENT;
    delete process.env.DATABASE_URL;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-setup-c7-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_EXPERIMENTAL_POSTGRES = '1';

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const install = (extra: Record<string, unknown>) =>
    fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'C7 Site',
        adminUsername: 'admin',
        adminEmail: 'admin@c7.test',
        adminPassword: 'Password123',
        ...extra,
      }),
    });

  it('installs on SQLite and forgets the failed PostgreSQL choice', async () => {
    // Nothing listens on port 1, so the PostgreSQL install fails.
    const failed = await install({ databaseType: 'postgres', databaseUrl: 'postgresql://u:p@127.0.0.1:1/mayo' });
    expect(failed.status).toBe(400);
    expect(((await failed.json()) as { error: { message: string } }).error.message).toMatch(/Nothing answered at the database address/);
    expect(existsSync(join(tempBaseDir, 'data', 'installed.lock'))).toBe(false);

    const res = await install({ databaseType: 'sqlite' });
    expect(res.status).toBe(200);
    expect(process.env.DATABASE_CLIENT).toBeUndefined();
    expect(process.env.DATABASE_URL).toBeUndefined();
    expect(getDatabase().dialect).toBe('sqlite');
    expect(existsSync(process.env.DATABASE_PATH!)).toBe(true);
    const envPath = join(tempBaseDir, '.env');
    const envText = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
    expect(envText).not.toMatch(/^DATABASE_(CLIENT|URL)=/m);
  }, 30_000);
});
