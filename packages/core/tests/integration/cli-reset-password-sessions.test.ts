import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';

// A password reset on the server (lost or stolen password) must sign the user out everywhere,
// like the emailed reset link does; otherwise whoever holds an old session cookie stays signed in.
describe('CLI user:reset-password ends the user\'s sessions', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  async function login(password: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }

  async function meStatus(cookie: string): Promise<number> {
    return (await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } })).status;
  }

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-cli-reset-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();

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
        siteTitle: 'CLI reset',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('signs out every existing session and the new password works', async () => {
    const oldCookie = await login('Password123!');
    expect(await meStatus(oldCookie)).toBe(200);

    const out = await runCli(['user:reset-password', 'admin', 'NewPassword999!'], { baseDir: tempBaseDir, dbPath });
    expect(out).toContain("Password reset for user 'admin'");

    expect(await meStatus(oldCookie)).toBe(401);
    const newCookie = await login('NewPassword999!');
    expect(await meStatus(newCookie)).toBe(200);
  });

  it('--stdin reads the new password from standard input (kept out of shell history)', async () => {
    const out = await runCli(['user:reset-password', 'admin', '--stdin'], {
      baseDir: tempBaseDir,
      dbPath,
      readStdin: async () => 'FromStdin12345!\n',
    });
    expect(out).toBe("Password reset for user 'admin'. Application passwords were ended too.");
    expect(out).not.toContain('FromStdin12345!');
    expect(await meStatus(await login('FromStdin12345!'))).toBe(200);
  });

  it('--stdin refuses a short or empty password', async () => {
    await expect(
      runCli(['user:reset-password', 'admin', '--stdin'], { baseDir: tempBaseDir, dbPath, readStdin: async () => 'short\n' })
    ).rejects.toThrow(/min 8 chars/);
  });
});
