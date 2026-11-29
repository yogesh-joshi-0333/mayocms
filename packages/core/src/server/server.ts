/**
 * @module server.ts
 * @description Primary entry point for the mayo unified server.
 * Instantiates Express + Astro SSR middleware in a single Node.js process.
 *
 * Related: TASK-101 in /var/www/html/plan/mayo/implementation/phases.md
 */

import { createServer, type Server } from 'node:http';
import { createApp } from './app.js';
import { loadEnvConfig } from './config/env.js';
import { getDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';
import { startPostScheduler } from './services/content/scheduler.js';
import { startBackupScheduler } from './services/db/backup-service.js';
import { startJobWorker } from './services/jobs/job-queue.js';

export async function startServer(): Promise<Server> {
  const env = loadEnvConfig();
  const PORT = env.PORT;
  const HOST = env.HOST;
  const logger = createLogger();

  try {
    const { db } = getDatabase(env.DATABASE_PATH);
    runMigrations(db);

    const app = await createApp({ logger });

    const server = createServer(app);
    const stopScheduler = startPostScheduler();
    const stopBackupScheduler = startBackupScheduler();
    const stopJobWorker = startJobWorker();

    await new Promise<void>((resolve) => {
      server.listen(PORT, HOST, () => {
        const addr = server.address();
        const actualPort = addr && typeof addr === 'object' ? addr.port : PORT;
        logger.info(`🚀 mayo server running at http://${HOST}:${actualPort}`);
        logger.info(`   Site URL: ${env.SITE_URL}`);
        logger.info(`   Environment: ${env.NODE_ENV}`);
        resolve();
      });
    });

    // Graceful shutdown
    const shutdown = (signal: string) => {
      logger.info(`Received ${signal}. Shutting down gracefully...`);
      stopScheduler();
      stopBackupScheduler();
      stopJobWorker();
      server.close(() => {
        logger.info('Server closed. Goodbye.');
        process.exit(0);
      });

      // Force exit after 10 seconds
      setTimeout(() => {
        logger.error('Forced shutdown after timeout.');
        process.exit(1);
      }, 10_000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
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
    logger.fatal({ err: error }, 'Failed to start mayo server');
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
