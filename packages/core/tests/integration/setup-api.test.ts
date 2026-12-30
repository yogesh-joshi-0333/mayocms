import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execGet } from '../../src/server/db/async-adapter.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

describe('TASK-104: Visual Setup Wizard REST API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;
  const prevPgFlag = process.env.MAYO_EXPERIMENTAL_POSTGRES;

  beforeAll(async () => {
    delete process.env.MAYO_EXPERIMENTAL_POSTGRES; // these tests check the flag's default (off)
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-setup-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');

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

    if (prevPgFlag !== undefined) process.env.MAYO_EXPERIMENTAL_POSTGRES = prevPgFlag;
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

  it('rejects an unknown time zone with 400', async () => {
    const res = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Tz', timezone: 'Mars/Olympus', adminUsername: 'superadmin',
        adminEmail: 'admin@acme.test', adminPassword: 'Password123', databaseType: 'sqlite',
      }),
    });
    expect(res.status).toBe(400);
  });

  it('tests database connections via POST /api/v1/setup/test-db before install', async () => {
    const healthRes = await fetch(`${baseUrl}/api/v1/setup/health`);
    const healthBody = (await healthRes.json()) as { data: { experimentalPostgres: boolean } };
    expect(healthBody.data.experimentalPostgres).toBe(false);

    const sqliteRes = await fetch(`${baseUrl}/api/v1/setup/test-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ databaseType: 'sqlite' }),
    });
    expect(sqliteRes.status).toBe(200);
    const sqliteBody = (await sqliteRes.json()) as { success: boolean; data: { ok: boolean } };
    expect(sqliteBody.success).toBe(true);
    expect(sqliteBody.data.ok).toBe(true);

    // Without MAYO_EXPERIMENTAL_POSTGRES=1, postgres is disabled
    const disabledPgRes = await fetch(`${baseUrl}/api/v1/setup/test-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ databaseType: 'postgres', databaseUrl: 'postgresql://u:p@localhost:5432/db' }),
    });
    expect(disabledPgRes.status).toBe(400);
    expect(((await disabledPgRes.json()) as { error: { code: string } }).error.code).toBe(
      'UNSUPPORTED_DATABASE_TYPE'
    );

    const prevFlag = process.env.MAYO_EXPERIMENTAL_POSTGRES;
    process.env.MAYO_EXPERIMENTAL_POSTGRES = '1';
    try {
      const expHealth = (await (await fetch(`${baseUrl}/api/v1/setup/health`)).json()) as {
        data: { experimentalPostgres: boolean };
      };
      expect(expHealth.data.experimentalPostgres).toBe(true);

      const badPgRes = await fetch(`${baseUrl}/api/v1/setup/test-db`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ databaseType: 'postgres', databaseUrl: 'http://not-postgres' }),
      });
      expect(badPgRes.status).toBe(400);
      expect(((await badPgRes.json()) as { error: { code: string } }).error.code).toBe(
        'INVALID_DATABASE_URL'
      );
    } finally {
      if (prevFlag === undefined) delete process.env.MAYO_EXPERIMENTAL_POSTGRES;
      else process.env.MAYO_EXPERIMENTAL_POSTGRES = prevFlag;
    }
  });

  it('sends a setup test email only through the configured mail server, never a supplied one', async () => {
    const sent: MailMessage[] = [];
    setMailTransport(async (msg) => { sent.push(msg); return { sent: true }; });
    try {
      const res = await fetch(`${baseUrl}/api/v1/setup/test-mail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // A supplied host/password must be ignored, not used (open-relay guard).
        body: JSON.stringify({ adminEmail: 'admin@acme.test', smtpHost: 'evil.example', smtpPass: 'x' }),
      });
      expect(res.status).toBe(200);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.to).toBe('admin@acme.test');
      expect(sent[0]?.subject).toContain('Test email');
    } finally {
      setMailTransport(null);
    }
    const bad = await fetch(`${baseUrl}/api/v1/setup/test-mail`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail: 'not-an-email' }),
    });
    expect(bad.status).toBe(400);
    // No mail server configured on this test site: plain guidance, no send.
    const prevHost = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    try {
      const none = await fetch(`${baseUrl}/api/v1/setup/test-mail`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail: 'admin@acme.test' }),
      });
      expect(none.status).toBe(400);
      const body = (await none.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('EMAIL_NOT_CONFIGURED');
      expect(body.error.message).toContain('Settings -> Email');
    } finally {
      if (prevHost !== undefined) process.env.SMTP_HOST = prevHost;
    }
  });

  it('completes installation, seeds Argon2id super-admin, writes installed.lock, and locks setup', async () => {
    const res = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Acme White-Label CMS',
        tagline: 'Built with Astro + Express',
        timezone: 'Asia/Kolkata',
        adminUsername: 'superadmin',
        adminEmail: 'admin@acme.test',
        adminPassword: 'Password123',
        databaseType: 'sqlite',
        siteKind: 'shop',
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
    const { users, roles, siteSettings } = schemaFor(db);
    const adminUser = await execGet(db.select().from(users).where(eq(users.username, 'superadmin')));
    expect(adminUser).toBeDefined();
    expect(adminUser?.roleId).toBe('super-admin');
    expect(await argon2.verify(adminUser!.passwordHash, 'Password123')).toBe(true);

    const allRoles = await execAll(db.select().from(roles));
    expect(allRoles.length).toBe(6);

    const brandSetting = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'brand_name')));
    expect(brandSetting?.value).toBe('Acme Studio');
    const tzSetting = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'timezone')));
    expect(tzSetting?.value).toBe('Asia/Kolkata');
    // "What are you building?": the choice is kept as a private setting, nothing is installed by it.
    const kindSetting = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_kind')));
    expect(kindSetting?.value).toBe('shop');
    expect(kindSetting?.isPublic).toBe(false);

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

    // Verify /api/v1/setup/test-db is also locked after install
    const lockedTestDb = await fetch(`${baseUrl}/api/v1/setup/test-db`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ databaseType: 'sqlite' }),
    });
    expect(lockedTestDb.status).toBe(403);
    const lockedTestMail = await fetch(`${baseUrl}/api/v1/setup/test-mail`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail: 'admin@acme.test' }),
    });
    expect(lockedTestMail.status).toBe(403);
  });
});

describe('setup: site kinds route', () => {
  it('is behind the setup code', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-setup-kinds-'));
    const prev = process.env.MAYO_SITE_DIR;
    process.env.MAYO_SITE_DIR = dir;
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    const server = createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    try {
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/setup/site-kinds`);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('SETUP_TOKEN_INVALID');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      closeDatabase();
      if (prev === undefined) delete process.env.MAYO_SITE_DIR;
      else process.env.MAYO_SITE_DIR = prev;
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
