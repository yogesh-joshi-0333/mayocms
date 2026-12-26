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
  'req.headers["x-mayo-setup-token"]', 'req.headers["x-api-key"]',
];

const SECRET_QUERY = /([?&](?:token|key|code|secret|password|sig|signature|access_token|setup_token)=)[^&#]*/gi;

/** An address for a log line: the values of secret query names and a download token are hidden. */
export function redactUrl(url: string): string {
  return url.replace(SECRET_QUERY, '$1[Redacted]').replace(/(\/api\/v1\/downloads\/)[^/?#]+/, '$1[Redacted]');
}

/** Serializers for the request log: the address goes through `redactUrl`. */
export const requestLogSerializers = {
  req: (req: { url?: string; query?: Record<string, unknown> } & Record<string, unknown>) => {
    if (!req || typeof req !== 'object') return req;
    const out: Record<string, unknown> = { ...req };
    if (typeof req.url === 'string') out.url = redactUrl(req.url);
    if (req.query && typeof req.query === 'object') {
      out.query = Object.fromEntries(Object.entries(req.query).map(([k, v]) => [k, /^(token|key|code|secret|password|sig|signature|access_token|setup_token)$/i.test(k) ? '[Redacted]' : v]));
    }
    return out;
  },
};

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
    serializers: requestLogSerializers,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
