/**
 * @module logger.ts
 * @description Creates a structured Pino logger instance for mayo.
 * Uses pino-pretty in development for human-readable output.
 */

import { createRequire } from 'node:module';
import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import type pinoPretty from 'pino-pretty';
import { getSavedSetting } from './config/env.js';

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

const LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

/**
 * The level in use: the environment wins, then the level saved under
 * Settings → Server operation, then debug outside production and info in
 * it. A saved value that is not a level is ignored, so a corrupt setting
 * can never stop logging or silence it by accident.
 */
export function currentLogLevel(): string {
  const fromEnv = process.env.LOG_LEVEL;
  if (fromEnv && LOG_LEVELS.has(fromEnv)) return fromEnv;
  const saved = getSavedSetting('LOG_LEVEL');
  if (saved && LOG_LEVELS.has(saved)) return saved;
  return process.env.NODE_ENV !== 'production' ? 'debug' : 'info';
}

// Loggers made at import time, before the saved settings are read, would
// otherwise keep the boot level for the life of the process. A child logger
// copies its parent's level when it is made and does not follow later
// changes, so children are registered too.
const liveLoggers = new Set<WeakRef<Logger>>();
const registered = Symbol('mayo-logger-registered');

function registerLogger(logger: Logger): Logger {
  liveLoggers.add(new WeakRef(logger));
  const marked = logger as Logger & { [registered]?: boolean };
  if (!marked[registered]) {
    marked[registered] = true;
    const child = logger.child.bind(logger) as unknown as (...args: unknown[]) => Logger;
    (logger as { child: unknown }).child = (...args: unknown[]) => registerLogger(child(...args));
  }
  return logger;
}

/** Puts every logger made so far, children included, on the level now in use. */
export function applySavedLogLevel(): void {
  const level = currentLogLevel();
  for (const ref of liveLoggers) {
    const logger = ref.deref();
    if (!logger) liveLoggers.delete(ref);
    else if (logger.level !== level) logger.level = level;
  }
}

let prettyStream: DestinationStream | undefined;
/**
 * Readable log lines for development. One stream for all loggers, in this process: a pino `transport` starts a
 * thread per logger, and every command then waited seconds for a dozen of them to start and stop.
 */
function readableStream(): DestinationStream {
  prettyStream ??= (createRequire(import.meta.url)('pino-pretty') as typeof pinoPretty)({
    colorize: true,
    translateTime: 'SYS:standard',
    ignore: 'pid,hostname',
    sync: true,
  });
  return prettyStream;
}

export function createLogger(): Logger {
  const options: LoggerOptions = {
    level: currentLogLevel(),
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    serializers: requestLogSerializers,
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return registerLogger(process.env.NODE_ENV === 'production' ? pino(options) : pino(options, readableStream()));
}
