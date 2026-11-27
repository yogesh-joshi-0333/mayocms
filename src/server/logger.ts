/**
 * @module logger.ts
 * @description Creates a structured Pino logger instance for astro-press.
 * Uses pino-pretty in development for human-readable output.
 */

import pino, { type Logger } from 'pino';

export function createLogger(): Logger {
  const isDev = process.env.NODE_ENV !== 'production';

  return pino({
    level: process.env.LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
    transport: isDev
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        }
      : undefined,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
