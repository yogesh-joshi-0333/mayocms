/**
 * @module server.ts
 * @description Primary entry point for the mayo unified server.
 * Instantiates Express + Astro SSR middleware in a single Node.js process.
 */

import { createServer, type Server } from 'node:http';
import { createApp } from './app.js';
import { loadEnvConfig, nodeEnvWarning } from './config/env.js';
import { loadSiteConfig } from './config/site-config.js';
import { detectDatabaseDialect, getDatabase } from './db/client.js';
import { runDialectMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';
import { assertDatabaseFileKept, formatStartupError } from './startup-errors.js';
import { listenWithPortPrompt } from './listen.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir, PACKAGE_DIR } from './config/paths.js';
import { startPostScheduler } from './services/content/scheduler.js';
import { startBackupScheduler } from './services/db/backup-service.js';
import { applyPageCacheSettings } from './services/system/ops-settings.js';
import { startJobWorker } from './services/jobs/job-queue.js';
import { startAuditRetention } from './services/audit/audit-log-service.js';
import { startPrivacyRetention } from './services/privacy/personal-data.js';
import { startSessionCleanup } from './services/auth/auth-service.js';
import { isSystemInstalled } from './services/installer/health-check.js';
import { ensureSetupToken, formatSetupBanner } from './services/installer/setup-token.js';
import { shutdownServer } from './shutdown.js';
import { resolveProcessMode } from './process-mode.js';
import { isOfficialMarketplace } from './services/marketplace/package-signing.js';
import { confirmUpdateHealthy } from './services/system/updater/health.js';

export async function startServer(): Promise<Server> {
  let env: ReturnType<typeof loadEnvConfig>;
  try {
    await loadSiteConfig(getSiteDir());
    env = loadEnvConfig(true);
  } catch (error) {
    process.stderr.write(`${formatStartupError(error, { siteDir: getSiteDir() })}\n`);
    process.exit(1);
  }
  const PORT = env.PORT;
  const HOST = env.HOST;
  const logger = createLogger();
  const siteDir = getSiteDir();
  logger.info(`   Site folder: ${siteDir}`);
  // A catalogue that is not Mayo's needs its publisher's keys, or its packages are only checked by their hash.
  if (!isOfficialMarketplace(env.MARKETPLACE_URL) && !env.MAYO_MARKETPLACE_KEYS) {
    logger.warn('MARKETPLACE_URL is a custom catalogue and MAYO_MARKETPLACE_KEYS is empty: its packages are NOT signature-checked. Set the publisher key(s) to require signed packages.');
  }
  // Older versions kept the dev site inside the framework package; don't lose track of it.
  if (siteDir !== PACKAGE_DIR && existsSync(join(PACKAGE_DIR, 'data', 'mayo.db')) && !existsSync(join(siteDir, 'data', 'mayo.db'))) {
    logger.warn(
      `Found site data from an older Mayo version in ${join(PACKAGE_DIR, 'data')}. ` +
        `To keep it, stop Mayo and move the "data" and "uploads" folders (and any uploaded themes/plugins) into ${siteDir}.`
    );
  }

  const databaseServer = detectDatabaseDialect() !== 'sqlite';
  try {
    if (!databaseServer) assertDatabaseFileKept(siteDir, env.DATABASE_PATH);
    const connection = getDatabase(env.DATABASE_PATH);
    await runDialectMigrations(connection);
    // Saved page-cache limits apply from the first visitor; defaults stand if unreadable.
    await applyPageCacheSettings(connection.db).catch(() => undefined);

    const app = await createApp({ logger });

    const server = createServer(app);
    const mode = resolveProcessMode();
    const noop = () => undefined;
    const stopScheduler = mode.background ? startPostScheduler() : noop;
    const stopBackupScheduler = mode.background ? startBackupScheduler() : noop;
    const stopJobWorker = mode.background ? startJobWorker() : noop;
    const stopSessionCleanup = mode.background ? startSessionCleanup() : noop;
    const stopAuditRetention = mode.background
      ? startAuditRetention(() => getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db')).db)
      : noop;
    const stopPrivacyRetention = mode.background
      ? startPrivacyRetention(() => getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db')).db)
      : noop;

    const actualPort = mode.http ? await listenWithPortPrompt(server, PORT, HOST) : PORT;
    if (!mode.http) logger.info('WORKER_ONLY: running scheduled work and jobs, not listening for HTTP.');
    if (!mode.background) logger.info('JOBS_DISABLED: this node serves HTTP only; scheduled work and jobs run elsewhere.');
    if (mode.http) logger.info(`🚀 mayo server running at http://${HOST}:${actualPort}`);
    logger.info(`   Site URL: ${env.SITE_URL}`);
    logger.info(`   Environment: ${env.NODE_ENV}`);
    const envWarning = nodeEnvWarning(env.NODE_ENV, env.SITE_URL);
    if (envWarning) logger.warn(envWarning);
    if (env.NODE_ENV === 'production' && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(env.SITE_URL)) {
      logger.warn('SITE_URL is still a local address. Set SITE_URL in .env to the address visitors use (https://example.com): it goes into canonical links, the sitemap, the feed and emails.');
    }
    if (!isSystemInstalled(siteDir)) {
      const code = ensureSetupToken(siteDir);
      logger.info(`   Setup code: ${code} (also in ${join(siteDir, 'data', 'setup-token')})`);
      process.stdout.write(`${formatSetupBanner(env.SITE_URL, actualPort, code)}\n`);
    }
    if (actualPort !== PORT) {
      logger.warn(`Using port ${actualPort} for this run. To keep it, set PORT=${actualPort} in ${join(siteDir, '.env')} (and update SITE_URL).`);
    }

    if (mode.http) confirmUpdateHealthy(siteDir, actualPort, logger, fetch, HOST);

    // Graceful shutdown
    const shutdown = (signal: string) => {
      logger.info(`Received ${signal}. Shutting down gracefully...`);
      void shutdownServer(server, [stopScheduler, stopBackupScheduler, stopJobWorker, stopSessionCleanup, stopAuditRetention, stopPrivacyRetention]).then(() => {
        logger.info('Server closed. Goodbye.');
        process.exit(0);
      });

      // Force exit after 10 seconds
      setTimeout(() => {
        logger.error('Forced shutdown after timeout.');
        process.exit(1);
      }, 15_000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    // Under the supervisor, a stop request arrives over IPC (signals do not reach a child on Windows).
    process.on('message', (message) => {
      if ((message as { type?: string } | null)?.type === 'shutdown') shutdown('supervisor');
    });
    process.on('SIGINT', () => shutdown('SIGINT'));

    // Catch unhandled promise rejections
    process.on('unhandledRejection', (reason) => {
      logger.error({ err: reason }, 'Unhandled promise rejection');
    });

    process.on('uncaughtException', (error) => {
      logger.fatal({ err: error }, 'Uncaught exception — shutting down');
      process.exit(1);
    });

    return server;
  } catch (error) {
    process.stderr.write(`${formatStartupError(error, { siteDir: getSiteDir(), port: PORT, databasePath: env.DATABASE_PATH, databaseServer })}\n`);
    // Full error only when asked for (LOG_LEVEL=debug); users get the one-line instruction above.
    if (process.env.LOG_LEVEL === 'debug' || process.env.LOG_LEVEL === 'trace') logger.debug({ err: error }, 'Startup failure details');
    process.exit(1);
  }
}

const isDirectServerRun =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts'));

if (isDirectServerRun) {
  void startServer();
}
