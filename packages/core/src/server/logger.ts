/**
 * @module logger.ts
 * @description Creates a structured Pino logger instance for mayo.
 * Uses pino-pretty in development for human-readable output.
 */

import pino, { type Logger } from 'pino';

/** Paths whose values are never written to a log line. */
export const REDACT_PATHS = [
  'password', 'newPassword', 'currentPassword', 'token', 'secret', 'apiKey', 'api_key', 'authorization', 'cookie',
  '*.password', '*.newPassword', '*.currentPassword', '*.token', '*.secret', '*.apiKey', '*.api_key', '*.authorization', '*.cookie',
  'databaseUrl', 'DATABASE_URL', 'smtpPass', 'SMTP_PASS', 'secretKey', 'MAYO_SECRET_KEY', 'accessKey', 'secretAccessKey', 'totpSecret', 'clientSecret', 'webhookSecret',
  '*.databaseUrl', '*.DATABASE_URL', '*.smtpPass', '*.SMTP_PASS', '*.secretKey', '*.MAYO_SECRET_KEY', '*.accessKey', '*.secretAccessKey', '*.totpSecret', '*.clientSecret', '*.webhookSecret',
  'req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]',
];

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
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
