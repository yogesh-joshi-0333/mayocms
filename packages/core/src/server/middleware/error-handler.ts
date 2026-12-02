/**
 * @module error-handler.ts
 * @description Global Express error handling middleware.
 * Catches all unhandled errors and returns a canonical error response.
 * Never leaks stack traces or database errors to the client.
 *
 * Related: Rule 9 (Standardized Error Handling)
 */

import type { Request, Response, NextFunction, ErrorRequestHandler } from 'express';
import type { Logger } from 'pino';

export interface AppError extends Error {
  httpStatus?: number;
  code?: string;
  details?: unknown;
}

export const NATIVE_MODULE_MISMATCH_MESSAGE =
  'A native module was built for a different Node.js version. Stop Mayo, run "npm rebuild" in the Mayo folder, then start it again.';

export function isNativeModuleMismatch(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  return e.code === 'ERR_DLOPEN_FAILED' || /NODE_MODULE_VERSION/.test(String(e.message ?? ''));
}

export function globalErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: AppError, req: Request, res: Response, _next: NextFunction): void => {
    // A native addon (better-sqlite3, argon2, sharp) compiled for another Node.js version.
    // Common after switching Node versions; tell the operator how to fix it.
    if (isNativeModuleMismatch(err)) {
      logger.error({ err }, NATIVE_MODULE_MISMATCH_MESSAGE);
      res.status(500).json({
        success: false,
        error: { code: 'NATIVE_MODULE_MISMATCH', message: NATIVE_MODULE_MISMATCH_MESSAGE, httpStatus: 500 },
        meta: { timestamp: new Date().toISOString(), version: '0.1.0' },
      });
      return;
    }

    if (process.env.TMP_DEBUG_ERR) console.error("TMPDEBUG", req.method, req.originalUrl, err);
    const httpStatus = err.httpStatus ?? 500;
    const code = err.code ?? 'INTERNAL_SERVER_ERROR';

    // Log internal error details (never sent to client)
    logger.error(
      {
        err,
        method: req.method,
        url: req.originalUrl,
        statusCode: httpStatus,
        code,
      },
      `Request error: ${err.message}`
    );

    // Canonical error response — never expose stack traces
    res.status(httpStatus).json({
      success: false,
      error: {
        code,
        message:
          httpStatus >= 500
            ? 'An internal server error occurred. Please try again later.'
            : err.message,
        httpStatus,
      },
      meta: {
        timestamp: new Date().toISOString(),
        version: '0.1.0',
      },
    });
  };
}
