/**
 * @module startup-errors.ts
 * @description Turns common startup failures into short messages that say what to fix,
 * instead of a stack trace.
 */

import { join } from 'node:path';
import { ConfigError } from './config/env.js';
import { isNativeModuleMismatch, NATIVE_MODULE_MISMATCH_MESSAGE } from './middleware/error-handler.js';

export function formatStartupError(err: unknown, ctx: { siteDir: string; port?: number }): string {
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
  return `Mayo could not start: ${err instanceof Error ? err.message : String(err)}`;
}
