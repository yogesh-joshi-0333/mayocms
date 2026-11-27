import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { roles, siteSettings, users } from '../../src/server/db/schema.js';

describe('TASK-104: Visual Setup Wizard REST API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.ASTROPRESS_BASE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'astropress-setup-'));
    process.env.ASTROPRESS_BASE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'astro-press.db');

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.ASTROPRESS_BASE_DIR;
    else process.env.ASTROPRESS_BASE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true });
  });

  it('rejects weak passwords or invalid payloads with 400 VALIDATION_ERROR', async () => {
    const res = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Test Site',
        adminUsername: 'admin',
        adminEmail: 'not-an-email',
        adminPassword: 'weak',
      }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; details: unknown[] };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.length).toBeGreaterThan(0);
  });

  it('completes installation, seeds Argon2id super-admin, writes installed.lock, and locks setup', async () => {
    const res = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Acme White-Label CMS',
        tagline: 'Built with Astro + Express',
        adminUsername: 'superadmin',
        adminEmail: 'admin@acme.test',
        adminPassword: 'Password123',
        databaseType: 'sqlite',
        branding: {
          brandName: 'Acme Studio',
          primaryColor: '#2563eb',
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { redirectUrl: string };
    };
    expect(body.success).toBe(true);
    expect(body.data.redirectUrl).toBe('/admin/login');

    // Verify lockfile exists
    expect(existsSync(join(tempBaseDir, 'data', 'installed.lock'))).toBe(true);

    // Verify DB records
    const { db } = getDatabase();
    const adminUser = db.select().from(users).where(eq(users.username, 'superadmin')).get();
    expect(adminUser).toBeDefined();
    expect(adminUser?.roleId).toBe('super-admin');
    expect(await argon2.verify(adminUser!.passwordHash, 'Password123')).toBe(true);

    const allRoles = db.select().from(roles).all();
    expect(allRoles.length).toBe(5);

    const brandSetting = db
      .select()
      .from(siteSettings)
      .where(eq(siteSettings.key, 'brand_name'))
      .get();
    expect(brandSetting?.value).toBe('Acme Studio');

    // Verify subsequent POST /install returns 403 SETUP_LOCKED
    const lockedRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Second Try',
        adminUsername: 'hacker',
        adminEmail: 'hacker@acme.test',
        adminPassword: 'Password123',
      }),
    });
    expect(lockedRes.status).toBe(403);
    const lockedBody = (await lockedRes.json()) as { error: { code: string } };
    expect(lockedBody.error.code).toBe('SETUP_LOCKED');

    // Verify /api/v1/health is now accessible (no longer 503 SYSTEM_NOT_INSTALLED)
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    expect(healthRes.status).toBe(200);
  });
});
