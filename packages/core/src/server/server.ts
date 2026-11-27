/**
 * @module server.ts
 * @description Primary entry point for the astro-press unified server.
 * Instantiates Express + Astro SSR middleware in a single Node.js process.
 *
 * Related: TASK-101 in /var/www/html/plan/astro-press/implementation/phases.md
 */

import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadEnvConfig } from './config/env.js';
import { createLogger } from './logger.js';
import { startPostScheduler } from './services/content/scheduler.js';

const env = loadEnvConfig();
const PORT = env.PORT;
const HOST = env.HOST;

const logger = createLogger();

async function startServer(): Promise<void> {
  try {
    const app = await createApp({ logger });

    const server = createServer(app);
    const stopScheduler = startPostScheduler();

    server.listen(PORT, HOST, () => {
      logger.info(`🚀 astro-press server running at http://${HOST}:${PORT}`);
      logger.info(`   Site URL: ${env.SITE_URL}`);
      logger.info(`   Environment: ${env.NODE_ENV}`);
    });

    // Graceful shutdown
    const shutdown = (signal: string) => {
      logger.info(`Received ${signal}. Shutting down gracefully...`);
      stopScheduler();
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
  } catch (error) {
    logger.fatal({ err: error }, 'Failed to start astro-press server');
    process.exit(1);
  }
}

startServer();
