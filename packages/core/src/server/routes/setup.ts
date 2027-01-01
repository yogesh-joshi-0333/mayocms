/**
 * @module routes/setup.ts
 * @description Setup wizard REST API endpoints.
 * Handles system health checks and the 5-minute installation workflow.
 *
 * Related: TASK-104, FR-INST-001, FR-INST-002, FR-INST-003, architecture/api-design.md
 */

import { isValidTimeZone } from '../../shared/site-date.js';
import { updateEnvFile } from '../config/env-file.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { secretKeyConfigured } from '../services/ai/secret-box.js';

import { dirname, join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { detectMimeFromMagicBytes } from '../services/media/media-service.js';
import { getStorageProvider } from '../services/media/storage-provider.js';
import { sql } from 'drizzle-orm';
import { closeDatabase, createServerDatabase, getDatabase, type ServerDialect } from '../db/client.js';
import { validateMysqlUrl } from '../db/mysql-client.js';
import { validatePostgresUrl } from '../db/postgres-client.js';
import { runDialectMigrations } from '../db/migrate.js';
import {
  checkSystemHealth,
  getLockFilePath,
  isSystemInstalled,
} from '../services/installer/health-check.js';
import { seedInitialDatabase } from '../services/installer/seeder.js';
import { acquireInstallLock, isValidSetupToken, removeSetupToken } from '../services/installer/setup-token.js';
import { scheduleNextPublishJob } from '../services/content/scheduler.js';
import { getSiteDir, getUploadsDir } from '../config/paths.js';
import { setTelemetryEnabled, telemetryForcedOff } from '../services/system/telemetry.js';
import { API_VERSION } from '../http/api-version.js';
import { allSiteKindPlans, saveSiteKind, SITE_KINDS } from '../services/installer/site-kinds.js';
import { explainDatabaseError, hostKeepsNoFiles, knownDatabaseError, SQLITE_NOT_HERE } from '../db/database-url.js';
import { plainValidationMessage } from '../http/validation-message.js';
import { sendMail } from '../services/email/mailer.js';
import { isValidLogoUrl, LOGO_URL_MESSAGE } from '../../shared/logo-url.js';
import { isReservedAtSetup } from '../services/auth/reserved-usernames.js';

const InstallInputSchema = z.object({
  siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
  tagline: z.string().trim().max(200).optional().default(''),
  timezone: z
    .string()
    .trim()
    .max(60)
    .refine((tz) => isValidTimeZone(tz), { message: 'Unknown time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata.' })
    .optional(),
  adminUsername: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -')
    // The owner may pick admin/support; route-collision names may not be picked.
    .refine((name) => !isReservedAtSetup(name), 'That username is reserved for the site itself. Choose another one.'),
  adminEmail: z.string().trim().max(254).email('Valid email address is required'),
  adminPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(100)
    .regex(/[a-z]/, 'Password must contain a lowercase letter')
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/[0-9]/, 'Password must contain a number'),
  databaseType: z.enum(['sqlite', 'postgres', 'mysql']).default('sqlite'),
  databaseUrl: z.string().optional(),
  branding: z
    .object({
      brandName: z.string().trim().max(100).optional(),
      primaryColor: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Primary color must be a valid hex color (e.g., #3b82f6)')
        .optional(),
      logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE).optional(),
    })
    .optional(),
  /** Opt-in anonymous telemetry; off unless the installer ticks the box. */
  telemetry: z.boolean().optional().default(false),
  /** "What are you building?" (optional). Only remembered; the owner approves each suggestion later. */
  siteKind: z.enum(SITE_KINDS).optional(),
});

const TestDbInputSchema = z.object({
  databaseType: z.enum(['sqlite', 'postgres', 'mysql']).default('sqlite'),
  databaseUrl: z.string().trim().optional(),
});

/** Database servers the wizard offers; each is experimental and needs its own opt-in env flag. */
const SERVER_DATABASES: Record<ServerDialect, { label: string; flag: string; validateUrl: (url: string) => URL }> = {
  postgres: { label: 'PostgreSQL', flag: 'MAYO_EXPERIMENTAL_POSTGRES', validateUrl: validatePostgresUrl },
  mysql: { label: 'MySQL', flag: 'MAYO_EXPERIMENTAL_MYSQL', validateUrl: validateMysqlUrl },
};

/** A new site gets its own key for the secrets it stores (two-factor seeds, AI keys). */
export function ensureSecretKey(siteDir: string): void {
  if (secretKeyConfigured() || process.env.MAYO_SECRET_KEY) return;
  // The disk is not kept (Vercel): a key written now is gone later, and two-factor sign-in would lock its users out.
  if (process.env.MAYO_PACKAGES_READONLY === '1' || process.env.MAYO_PACKAGES_STORE === 'db') return;
  const key = randomBytes(32).toString('hex');
  updateEnvFile(siteDir, { MAYO_SECRET_KEY: key });
  process.env.MAYO_SECRET_KEY = key;
}

/** Null when the engine is enabled, otherwise the message to show. */
function serverDatabaseDisabled(type: ServerDialect): string | null {
  const { label, flag } = SERVER_DATABASES[type];
  return process.env[flag] === '1' ? null : `${label} support is experimental. Set ${flag}=1 to enable it.`;
}

function persistDatabaseEnv(baseDir: string, client: ServerDialect, databaseUrl: string): () => void {
  const envPath = join(baseDir, '.env');
  const previousFile = existsSync(envPath) ? readFileSync(envPath, 'utf8') : null;
  const previous = { DATABASE_CLIENT: process.env.DATABASE_CLIENT, DATABASE_URL: process.env.DATABASE_URL };
  process.env.DATABASE_CLIENT = client;
  process.env.DATABASE_URL = databaseUrl;
  updateEnvFile(baseDir, { DATABASE_CLIENT: client, DATABASE_URL: databaseUrl });
  // Undo for a failed install, so a later try (for example SQLite) does not still use this server.
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (previousFile === null) rmSync(envPath, { force: true });
    else writeFileSync(envPath, previousFile, { encoding: 'utf8', mode: 0o600 });
  };
}

function getBaseDir(): string {
  return getSiteDir();
}

/**
 * Setup routes that act before install: refused once installed, and only for whoever holds the one-time setup
 * code (printed at start, in data/setup-token). Runs before any body is read, so an upload is refused unread.
 */
function setupGuard(req: Request, res: Response, next: NextFunction): void {
  const baseDir = getBaseDir();
  if (isSystemInstalled(baseDir)) {
    res.status(403).json({
      success: false,
      error: { code: 'SETUP_LOCKED', message: 'Mayo is already installed. Setup is locked.', httpStatus: 403 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  if (!isValidSetupToken(baseDir, req.headers['x-mayo-setup-token'])) {
    res.status(403).json({
      success: false,
      error: {
        code: 'SETUP_TOKEN_INVALID',
        // No server path here: anyone can open /setup.
        message: 'Enter the setup code shown when Mayo started (also in the site folder, data/setup-token).',
        httpStatus: 403,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return;
  }
  next();
}

export function setupRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/setup/health
   * Verifies Node.js version, directory write permissions, and installation lock state.
   */
  router.get('/health', (_req: Request, res: Response) => {
    const report = checkSystemHealth(getBaseDir());

    res.json({
      success: true,
      // Once installed there is nothing left to check, and the server's details are nobody's business.
      data: report.isInstalled ? { isInstalled: true, telemetryAvailable: !telemetryForcedOff() } : { ...report, telemetryAvailable: !telemetryForcedOff() },
      meta: {
        timestamp: new Date().toISOString(),
        version: '1.0.0',
      },
    });
  });

  /**
   * POST /api/v1/setup/check-code
   * Lets the wizard check the setup code on its first step (the code is needed again by every setup call).
   */
  router.post(
    '/check-code',
    createRateLimiter({ name: 'setup-check-code', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    setupGuard,
    (_req: Request, res: Response) => {
      res.json({ success: true, data: { valid: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    }
  );

  /**
   * GET /api/v1/setup/site-kinds
   * "What are you building?": the five kinds with a suggested theme, plugins and pages. Only suggestions,
   * nothing is installed here; the owner approves each one on the setup screen.
   */
  router.get('/site-kinds', setupGuard, (_req: Request, res: Response) => {
    res.json({ success: true, data: { kinds: allSiteKindPlans() }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/setup/test-db
   * Validates SQLite or tests a PostgreSQL / MySQL connection URL before installation.
   */
  router.post(
    '/test-db',
    createRateLimiter({ name: 'setup-test-db', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    setupGuard,
    async (req: Request, res: Response) => {
      const baseDir = getBaseDir();
      if (isSystemInstalled(baseDir)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'SETUP_LOCKED',
            message: 'Mayo is already installed. Setup is locked.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const parsed = TestDbInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: plainValidationMessage(parsed.error.issues, 'Invalid database test request.'),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (parsed.data.databaseType === 'sqlite' && hostKeepsNoFiles()) {
        res.status(400).json({
          success: false,
          error: { code: 'UNSUPPORTED_DATABASE_TYPE', message: SQLITE_NOT_HERE, httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (parsed.data.databaseType === 'sqlite') {
        res.status(200).json({
          success: true,
          data: { ok: true, dialect: 'sqlite', message: 'Embedded SQLite is ready.' },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const type = parsed.data.databaseType;
      const { label, validateUrl } = SERVER_DATABASES[type];
      const disabled = serverDatabaseDisabled(type);
      if (disabled) {
        res.status(400).json({
          success: false,
          error: { code: 'UNSUPPORTED_DATABASE_TYPE', message: disabled, httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const dbUrl = (parsed.data.databaseUrl ?? '').trim();
      try {
        validateUrl(dbUrl);
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_DATABASE_URL',
            message: err instanceof Error ? err.message : `Invalid ${label} URL.`,
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const conn = createServerDatabase(type, dbUrl);
      try {
        await (conn.db as unknown as { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }).execute(sql`SELECT 1`);
        res.status(200).json({
          success: true,
          data: { ok: true, dialect: type, message: `${label} connection succeeded.` },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'DB_CONNECTION_FAILED',
            message: explainDatabaseError(err),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } finally {
        await conn.close();
      }
    }
  );

  /**
   * POST /api/v1/setup/test-mail
   * Sends one test email to the address being set up as admin, using only
   * the mail server already configured on this server (SMTP_* environment
   * or config file). The wizard never sends a mail host or password here:
   * a pre-install endpoint that took those would be an open relay / SSRF
   * hole. Setup code + rate limit + locked once installed, like test-db.
   * Without SMTP configured it says so plainly; email can be set up and
   * tested after install in Settings -> Email.
   */
  router.post(
    '/test-mail',
    createRateLimiter({ name: 'setup-test-mail', max: () => Math.min(5, getEnvConfig().PUBLIC_RATE_LIMIT_MAX), windowMs: 60_000 }),
    setupGuard,
    async (req: Request, res: Response) => {
      const parsed = z.object({ adminEmail: z.string().trim().email('Valid email address is required') }).safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email address first.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const result = await sendMail({
        to: parsed.data.adminEmail,
        subject: 'Test email from your new site',
        text: 'It works: this server can send email for your site. Password resets and notices will arrive here.',
      });
      if (result.sent) {
        res.status(200).json({
          success: true,
          data: { ok: true, message: `Test email sent to ${parsed.data.adminEmail}. Check the inbox and the spam folder.` },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const notConfigured = result.reason === 'not_configured';
      res.status(notConfigured ? 400 : 502).json({
        success: false,
        error: {
          code: notConfigured ? 'EMAIL_NOT_CONFIGURED' : 'TEST_FAILED',
          message: notConfigured
            ? 'No mail server is set up on this server yet, so no test email was sent. You can finish installing, then set up and test email in Settings -> Email.'
            : 'The test email was not sent. Check the mail server settings on this server, or finish installing and test again in Settings -> Email.',
          httpStatus: notConfigured ? 400 : 502,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    }
  );

  /**
   * POST /api/v1/setup/install
   * Runs migrations, seeds RBAC + Super Admin + settings, and writes data/installed.lock.
   */
  router.post('/install', createRateLimiter({ name: 'setup-install', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), setupGuard, async (req: Request, res: Response, next: NextFunction) => {
    const baseDir = getBaseDir();

    if (isSystemInstalled(baseDir)) {
      res.status(403).json({
        success: false,
        error: {
          code: 'SETUP_LOCKED',
          message: 'Mayo is already installed. Setup is locked.',
          httpStatus: 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = InstallInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid installation configuration provided.'),
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const input = parsed.data;
    const serverType = input.databaseType === 'sqlite' ? null : input.databaseType;
    const disabled = serverType ? serverDatabaseDisabled(serverType) : hostKeepsNoFiles() ? SQLITE_NOT_HERE : null;
    if (disabled) {
      res.status(400).json({
        success: false,
        error: { code: 'UNSUPPORTED_DATABASE_TYPE', message: disabled, httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const release = acquireInstallLock(baseDir);
    if (!release || isSystemInstalled(baseDir)) {
      release?.();
      res.status(release ? 403 : 409).json({
        success: false,
        error: release
          ? { code: 'SETUP_LOCKED', message: 'Mayo is already installed. Setup is locked.', httpStatus: 403 }
          : { code: 'INSTALL_IN_PROGRESS', message: 'Another installation is running. Wait for it to finish.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
    const hadExistingDb = existsSync(dbPath);
    const lockPath = getLockFilePath(baseDir);

    let restoreDatabaseEnv: (() => void) | null = null;
    if (serverType) {
      const dbUrl = (input.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
      try {
        SERVER_DATABASES[serverType].validateUrl(dbUrl);
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: err instanceof Error ? err.message : `Valid ${SERVER_DATABASES[serverType].label} URL is required.`,
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        release();
        return;
      }
      restoreDatabaseEnv = persistDatabaseEnv(baseDir, serverType, dbUrl);
    }

    try {
      if (serverType) {
        closeDatabase();
        const conn = getDatabase();
        await runDialectMigrations(conn);
        await seedInitialDatabase(conn.db, {
          siteTitle: input.siteTitle,
          tagline: input.tagline,
          timezone: input.timezone,
          adminUsername: input.adminUsername,
          adminEmail: input.adminEmail,
          adminPassword: input.adminPassword,
          branding: input.branding,
        });
      } else {
        const conn = getDatabase(dbPath);
        await runDialectMigrations(conn);
        const { db } = conn;
        await seedInitialDatabase(db, {
          siteTitle: input.siteTitle,
          tagline: input.tagline,
          timezone: input.timezone,
          adminUsername: input.adminUsername,
          adminEmail: input.adminEmail,
          adminPassword: input.adminPassword,
          branding: input.branding,
        });
      }

      ensureSecretKey(baseDir);
      if (input.telemetry) await setTelemetryEnabled(getDatabase(dbPath).db, true);
      if (input.siteKind) await saveSiteKind(getDatabase(dbPath).db, input.siteKind);

      mkdirSync(dirname(lockPath), { recursive: true });
      writeFileSync(
        lockPath,
        JSON.stringify(
          {
            installedAt: new Date().toISOString(),
            version: '1.0.0',
            databaseType: input.databaseType,
          },
          null,
          2
        ),
        { encoding: 'utf8', flag: 'wx' }
      );

      // startPostScheduler() ran at boot before any database existed; seed the job on the one just chosen.
      // Not fatal: the job worker re-seeds it too, and failing here must not undo a finished install.
      await scheduleNextPublishJob(getDatabase(dbPath).db).catch(() => undefined);
      removeSetupToken(baseDir);
      release();

      res.status(200).json({
        success: true,
        data: {
          message: 'Installation completed successfully.',
          redirectUrl: '/admin/login',
        },
        meta: {
          timestamp: new Date().toISOString(),
          version: '1.0.0',
        },
      });
    } catch (error) {
      // Only remove DB files if this request created a brand-new SQLite DB from scratch
      closeDatabase();
      restoreDatabaseEnv?.();
      if (input.databaseType === 'sqlite' && !hadExistingDb) {
        if (existsSync(dbPath)) rmSync(dbPath, { force: true });
        if (existsSync(`${dbPath}-wal`)) rmSync(`${dbPath}-wal`, { force: true });
        if (existsSync(`${dbPath}-shm`)) rmSync(`${dbPath}-shm`, { force: true });
      }
      release();
      // A wrong address or password is the visitor's to correct, not a fault of the server.
      const reason = serverType ? knownDatabaseError(error) : null;
      next(reason ? Object.assign(new Error(reason), { httpStatus: 400, code: 'DATABASE_CONNECTION_FAILED' }) : error);
    }
  });

  const maxBytes = getEnvConfig().MAX_UPLOAD_SIZE_MB * 1024 * 1024;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
  });

  /**
   * POST /api/v1/setup/logo
   * Uploads a site logo before installation completes. Locked once installed.
   */
  router.post(
    '/logo',
    createRateLimiter({ name: 'setup-logo', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    setupGuard,
    upload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      const baseDir = getBaseDir();
      if (isSystemInstalled(baseDir)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'SETUP_LOCKED',
            message: 'Mayo is already installed. Setup is locked.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (!req.file) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FILE',
            message: 'No file provided in multipart field "file".',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const mime = detectMimeFromMagicBytes(req.file.buffer);
      if (!mime || mime === 'application/pdf') {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_IMAGE_TYPE',
            message: 'Logo must be a valid JPEG, PNG, WebP, or GIF image.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      try {
        const webpBuffer = await sharp(req.file.buffer, { limitInputPixels: 40_000_000 })
          .rotate()
          .resize({ width: 512, withoutEnlargement: true })
          .webp({ quality: 85 })
          .toBuffer();

        const fileName = `setup-logo-${randomUUID().slice(0, 8)}.webp`;
        const storage = getStorageProvider(getUploadsDir());
        const url = await storage.putObject(fileName, webpBuffer, 'image/webp');

        res.status(201).json({
          success: true,
          data: { url },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/setup/import-site
   * "Start from an existing site" (HO14): a `mayo site:export` file becomes this site. Setup
   * code + rate limit + locked once installed, like install; the guard runs before the upload
   * is read. The database must still be empty: a site with content is never replaced here
   * (that is `mayo site:import --yes` on the server, with its safety backup).
   */
  const importUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        const dir = join(getBaseDir(), 'data', 'import-tmp');
        mkdirSync(dir, { recursive: true });
        cb(null, dir);
      },
      filename: (_req, _file, cb) => cb(null, `site-${randomUUID()}.zip`),
    }),
    limits: { fileSize: 512 * 1024 * 1024, files: 1 },
  });
  router.post(
    '/import-site',
    createRateLimiter({ name: 'setup-import-site', max: () => Math.min(5, getEnvConfig().PUBLIC_RATE_LIMIT_MAX), windowMs: 60_000 }),
    setupGuard,
    importUpload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      const baseDir = getBaseDir();
      const fail = (status: number, code: string, message: string) => {
        if (req.file) rmSync(req.file.path, { force: true });
        res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      };
      if (!req.file) return fail(400, 'MISSING_FILE', 'Choose the site transfer file made by "mayo site:export".');
      const release = acquireInstallLock(baseDir);
      if (!release || isSystemInstalled(baseDir)) {
        release?.();
        return fail(release ? 403 : 409, release ? 'SETUP_LOCKED' : 'INSTALL_IN_PROGRESS',
          release ? 'Mayo is already installed. Setup is locked.' : 'Another installation is running. Wait for it to finish.');
      }
      try {
        const transfer = await import('../services/db/site-transfer.js');
        const passphrase = typeof req.body?.passphrase === 'string' && req.body.passphrase ? req.body.passphrase : undefined;
        const manifest = await transfer.checkSiteTransfer(req.file.path, passphrase);
        const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
        const conn = getDatabase(dbPath);
        await runDialectMigrations(conn);
        if (await transfer.targetHasContent(conn)) {
          release();
          return fail(409, 'SITE_NOT_EMPTY', 'This database already holds a site, so nothing was replaced. Use "mayo site:import --yes" on the server to replace it (a safety backup is taken first).');
        }
        const { getBackupsDir } = await import('../services/db/backup-service.js');
        const targetUrl = typeof req.body?.url === 'string' && req.body.url.trim() ? req.body.url.trim() : process.env.SITE_URL;
        const done = await transfer.importSiteTransfer({
          conn, siteDir: baseDir, backupsDir: getBackupsDir(baseDir), file: req.file.path, passphrase, targetUrl,
        });
        ensureSecretKey(baseDir);
        const lockPath = getLockFilePath(baseDir);
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(lockPath, JSON.stringify({ installedAt: new Date().toISOString(), version: '1.0.0', databaseType: conn.dialect, importedFrom: manifest.sourceUrl }, null, 2), { encoding: 'utf8', flag: 'wx' });
        await scheduleNextPublishJob(conn.db).catch(() => undefined);
        removeSetupToken(baseDir);
        rmSync(req.file.path, { force: true });
        release();
        res.status(200).json({
          success: true,
          data: {
            message: 'Your site was imported. Sign in with the same user name and password as on the old site, then set up two-factor, passkeys and app passwords again.',
            files: done.files,
            redirectUrl: '/admin/login',
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      } catch (err) {
        release();
        if (req.file) rmSync(req.file.path, { force: true });
        const code = (err as { code?: string })?.code;
        if (code && typeof code === 'string' && err instanceof Error && err.name === 'SiteTransferError') {
          return fail(code === 'NEEDS_PASSPHRASE' ? 400 : 422, code, err.message);
        }
        next(err);
      }
    }
  );

  return router;
}
