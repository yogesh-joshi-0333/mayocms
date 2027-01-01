/**
 * @module startup-errors.ts
 * @description Turns common startup failures into short messages that say what to fix,
 * instead of a stack trace.
 */

import { statSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError } from './config/env.js';
import { knownDatabaseError } from './db/database-url.js';
import { getLockFilePath, isSystemInstalled } from './services/installer/health-check.js';
import { isNativeModuleMismatch, NATIVE_MODULE_MISMATCH_MESSAGE } from './middleware/error-handler.js';

/** Stops a start that would make a new, empty database for a site that is already set up: no one could sign in. */
export function assertDatabaseFileKept(siteDir: string, databasePath: string): void {
  if (databasePath === ':memory:' || !isSystemInstalled(siteDir)) return;
  if (statSync(databasePath, { throwIfNoEntry: false })?.size) return;
  throw new Error(
    `this site is set up, but its database file ${databasePath} is missing or empty. Put it back, for example from ${join(siteDir, 'data', 'backups')}. ` +
      `To set up a new, empty site instead, delete ${getLockFilePath(siteDir)}.`
  );
}

export function formatStartupError(err: unknown, ctx: { siteDir: string; port?: number; databasePath?: string; databaseServer?: boolean }): string {
  if (err instanceof ConfigError) {
    return [
      err.source
        ? `Mayo could not start: ${err.source} is invalid:`
        : `Mayo could not start: some settings are invalid (check ${join(ctx.siteDir, '.env')} or your environment variables):`,
      ...err.issues.map((i) => `  - ${i}`),
      err.source ? 'Fix it and start Mayo again. The options are listed in docs/developer-guide.md.' : 'Fix them and start Mayo again. All settings are listed in .env.example.',
      ...(err.issues.some((i) => i.startsWith('PORT:')) ? ['Tip: you can also pick the port when starting: npm start -- --port 5000'] : []),
    ].join('\n');
  }
  const code = (err as { code?: string } | null)?.code;
  if (code === 'EADDRINUSE') {
    return `Mayo could not start: port ${ctx.port ?? ''} is already in use. Stop the other program or set another PORT in ${join(ctx.siteDir, '.env')}.`;
  }
  if (code === 'EACCES') {
    return `Mayo could not start: no permission to use port ${ctx.port ?? ''}. Use a port above 1024 (e.g. PORT=4444) or run behind a reverse proxy.`;
  }
  if (isNativeModuleMismatch(err)) {
    return `Mayo could not start: ${NATIVE_MODULE_MISMATCH_MESSAGE}`;
  }
  if (/^SQLITE_(NOTADB|CORRUPT|CANTOPEN)/.test(code ?? '')) {
    const file = ctx.databasePath ?? 'data/mayo.db';
    return code!.startsWith('SQLITE_CANTOPEN')
      ? `Mayo could not start: the database file ${file} cannot be opened. Check that it is a file and that Mayo may read and write its folder.`
      : `Mayo could not start: the database file ${file} is damaged or is not a database. Put a good copy back, for example from ${join(ctx.siteDir, 'data', 'backups')}.`;
  }
  const database = ctx.databaseServer ? knownDatabaseError(err) : null;
  if (database) return `Mayo could not start: ${database} The address is DATABASE_URL in ${join(ctx.siteDir, '.env')} or your environment variables.`;
  return `Mayo could not start: ${err instanceof Error ? err.message : String(err)}`;
}
