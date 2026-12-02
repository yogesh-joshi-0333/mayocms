/**
 * @module routes/setup.ts
 * @description Setup wizard REST API endpoints.
 * Handles system health checks and the 5-minute installation workflow.
 *
 * Related: TASK-104, FR-INST-001, FR-INST-002, FR-INST-003, architecture/api-design.md
 */

import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { detectMimeFromMagicBytes } from '../services/media/media-service.js';
import { getStorageProvider } from '../services/media/storage-provider.js';
import { closeDatabase, getDatabase } from '../db/client.js';
import { createPostgresDatabase, validatePostgresUrl } from '../db/postgres-client.js';
import { runMigrations, runPostgresMigrations } from '../db/migrate.js';
import {
  checkSystemHealth,
  getLockFilePath,
  isSystemInstalled,
} from '../services/installer/health-check.js';
import { seedInitialDatabase } from '../services/installer/seeder.js';
import { scheduleNextPublishJob } from '../services/content/scheduler.js';
import { getSiteDir } from '../config/paths.js';

const InstallInputSchema = z.object({
  siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
  tagline: z.string().trim().max(200).optional().default(''),
  adminUsername: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
  adminEmail: z.string().trim().email('Valid email address is required'),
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
      logoUrl: z.string().trim().max(500).optional(),
    })
    .optional(),
});

const TestDbInputSchema = z.object({
  databaseType: z.enum(['sqlite', 'postgres']).default('sqlite'),
  databaseUrl: z.string().trim().optional(),
});

function persistPostgresEnv(baseDir: string, databaseUrl: string): void {
  const envPath = join(baseDir, '.env');
  const existing = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const filtered = existing.filter(
    (line) => !line.startsWith('DATABASE_CLIENT=') && !line.startsWith('DATABASE_URL=') && line.trim().length > 0
  );
  filtered.push('DATABASE_CLIENT=postgres');
  filtered.push(`DATABASE_URL=${databaseUrl}`);
  writeFileSync(envPath, `${filtered.join('\n')}\n`, 'utf8');
}

function getBaseDir(): string {
  return getSiteDir();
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
      data: report,
      meta: {
        timestamp: new Date().toISOString(),
        version: '1.0.0',
      },
    });
  });

  /**
   * POST /api/v1/setup/test-db
   * Validates SQLite or tests a PostgreSQL connection URL before installation.
   */
  router.post(
    '/test-db',
    createRateLimiter({ name: 'setup-test-db', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    async (req: Request, res: Response) => {
      const baseDir = getBaseDir();
      if (isSystemInstalled(baseDir)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'SETUP_LOCKED',
            message: 'mayo is already installed. Setup is locked.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      const parsed = TestDbInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid database test request.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      if (parsed.data.databaseType === 'sqlite') {
        res.status(200).json({
          success: true,
          data: { ok: true, dialect: 'sqlite', message: 'Embedded SQLite is ready.' },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      if (process.env.MAYO_EXPERIMENTAL_POSTGRES !== '1') {
        res.status(400).json({
          success: false,
          error: {
            code: 'UNSUPPORTED_DATABASE_TYPE',
            message: 'PostgreSQL support is experimental. Set MAYO_EXPERIMENTAL_POSTGRES=1 to enable it.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      const dbUrl = (parsed.data.databaseUrl ?? '').trim();
      try {
        validatePostgresUrl(dbUrl);
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_DATABASE_URL',
            message: err instanceof Error ? err.message : 'Invalid PostgreSQL URL.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      const pgConn = createPostgresDatabase(dbUrl);
      try {
        const ok = await pgConn.healthCheck();
        if (!ok) {
          throw new Error('Database health check returned no rows.');
        }
        res.status(200).json({
          success: true,
          data: { ok: true, dialect: 'postgres', message: 'PostgreSQL connection succeeded.' },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'DB_CONNECTION_FAILED',
            message: err instanceof Error ? err.message : 'Unable to connect to PostgreSQL.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } finally {
        await pgConn.close();
      }
    }
  );

  /**
   * POST /api/v1/setup/install
   * Runs migrations, seeds RBAC + Super Admin + settings, and writes data/installed.lock.
   */
  router.post('/install', createRateLimiter({ name: 'setup-install', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response, next: NextFunction) => {
    const baseDir = getBaseDir();

    if (isSystemInstalled(baseDir)) {
      res.status(403).json({
        success: false,
        error: {
          code: 'SETUP_LOCKED',
          message: 'mayo is already installed. Setup is locked.',
          httpStatus: 403,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const parsed = InstallInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid installation configuration provided.',
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const input = parsed.data;
    if (
      input.databaseType !== 'sqlite' &&
      !(input.databaseType === 'postgres' && process.env.MAYO_EXPERIMENTAL_POSTGRES === '1')
    ) {
      res.status(400).json({
        success: false,
        error: {
          code: 'UNSUPPORTED_DATABASE_TYPE',
          message:
            input.databaseType === 'postgres'
              ? 'PostgreSQL support is experimental. Set MAYO_EXPERIMENTAL_POSTGRES=1 to enable it.'
              : 'Only SQLite (and experimental PostgreSQL with MAYO_EXPERIMENTAL_POSTGRES=1) is supported.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const dbPath = process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
    const hadExistingDb = existsSync(dbPath);
    const lockPath = getLockFilePath(baseDir);

    if (input.databaseType === 'postgres') {
      const pgUrl = (input.databaseUrl ?? process.env.DATABASE_URL ?? '').trim();
      try {
        validatePostgresUrl(pgUrl);
      } catch (err) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: err instanceof Error ? err.message : 'Valid PostgreSQL URL is required.',
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      process.env.DATABASE_CLIENT = 'postgres';
      process.env.DATABASE_URL = pgUrl;
      persistPostgresEnv(baseDir, pgUrl);
    }

    try {
      if (input.databaseType === 'postgres') {
        closeDatabase();
        const conn = getDatabase();
        await runPostgresMigrations(conn.postgres!.db);
        await seedInitialDatabase(conn.db, {
          siteTitle: input.siteTitle,
          tagline: input.tagline,
          adminUsername: input.adminUsername,
          adminEmail: input.adminEmail,
          adminPassword: input.adminPassword,
          branding: input.branding,
        });
      } else {
        const { db } = getDatabase(dbPath);
        runMigrations(db);
        await seedInitialDatabase(db, {
          siteTitle: input.siteTitle,
          tagline: input.tagline,
          adminUsername: input.adminUsername,
          adminEmail: input.adminEmail,
          adminPassword: input.adminPassword,
          branding: input.branding,
        });
      }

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
      if (input.databaseType === 'sqlite' && !hadExistingDb) {
        if (existsSync(dbPath)) rmSync(dbPath, { force: true });
        if (existsSync(`${dbPath}-wal`)) rmSync(`${dbPath}-wal`, { force: true });
        if (existsSync(`${dbPath}-shm`)) rmSync(`${dbPath}-shm`, { force: true });
      }
      next(error);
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
    createRateLimiter({ name: 'setup-logo', max: getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    upload.single('file'),
    async (req: Request, res: Response, next: NextFunction) => {
      const baseDir = getBaseDir();
      if (isSystemInstalled(baseDir)) {
        res.status(403).json({
          success: false,
          error: {
            code: 'SETUP_LOCKED',
            message: 'mayo is already installed. Setup is locked.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
        const uploadsDir = process.env.MAYO_SITE_DIR
          ? join(process.env.MAYO_SITE_DIR, 'uploads')
          : getEnvConfig().UPLOADS_DIR;
        const storage = getStorageProvider(uploadsDir);
        const url = await storage.putObject(fileName, webpBuffer, 'image/webp');

        res.status(201).json({
          success: true,
          data: { url },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
