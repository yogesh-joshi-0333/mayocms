import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { runCli } from '../../src/server/cli.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('TASK 8: Smaller Fixes (Symlink ZIP Rejection & CLI user:create)', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-task8-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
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
        siteTitle: 'Task 8 Test',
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

  it('rejects symlink entries inside uploaded plugin ZIP archives', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'sym-plugin/plugin.json',
      Buffer.from(
        JSON.stringify({ slug: 'sym-plugin', name: 'Sym', version: '1.0.0', entry: 'index.cjs' })
      )
    );
    zip.addFile('sym-plugin/index.cjs', Buffer.from('module.exports = { register() {} };'));
    zip.addFile('sym-plugin/link.txt', Buffer.from('/etc/passwd'));
    const linkEntry = zip.getEntry('sym-plugin/link.txt');
    if (linkEntry) {
      // Set POSIX S_IFLNK (0o120777) in upper 16 bits of external attr
      linkEntry.header.attr = (0o120777 << 16) >>> 0;
    }

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }),
      'symlink.zip'
    );
    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: { code: string } };
    expect(json.error?.code).toBe('ZIP_SYMLINK_REJECTED');
  });

  it('creates a user with generated password via CLI user:create <login> <email> --role=<role>', async () => {
    const out = await runCli(['user:create', 'cliuser', 'cli@example.com', '--role=editor'], {
      baseDir: tempBaseDir,
      dbPath,
    });
    expect(out).toContain("Created user 'cliuser' (editor). Generated password: ");
    const generatedPassword = out.split('Generated password: ')[1]?.trim() ?? '';
    expect(generatedPassword.length).toBeGreaterThanOrEqual(12);

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cliuser', password: generatedPassword }),
    });
    expect(loginRes.status).toBe(200);
  });

  it('user:create says in plain words what is wrong, and creates nobody', async () => {
    const run = (...args: string[]) => runCli(['user:create', ...args], { baseDir: tempBaseDir, dbPath });
    await expect(run('zoe', 'not-an-email')).rejects.toThrow("'not-an-email' is not an email address.");
    await expect(run('a b', 'zoe@example.com')).rejects.toThrow(/3 to 30 letters/);
    await expect(run('CliUser', 'zoe@example.com')).rejects.toThrow('An account with this login already exists.');
    await expect(run('zoe', 'CLI@example.com')).rejects.toThrow('An account with this email address already exists.');
    await expect(run('zoe', 'zoe@example.com', '--role=chef')).rejects.toThrow(/no role 'chef'. Roles: .*editor/);
    expect(await run('zoe', 'zoe@example.com', '--role=author')).toContain("Created user 'zoe' (author)");
  });

  it('user:reset-password without a password generates one and prints it (so it never sits in the shell history)', async () => {
    const out = await runCli(['user:reset-password', 'cliuser'], { baseDir: tempBaseDir, dbPath });
    const generatedPassword = out.split('New password: ')[1]?.trim() ?? '';
    expect(generatedPassword.length).toBeGreaterThanOrEqual(12);
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cliuser', password: generatedPassword }),
    });
    expect(loginRes.status).toBe(200);
  });
});
