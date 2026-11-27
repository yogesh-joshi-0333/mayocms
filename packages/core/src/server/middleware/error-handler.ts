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

export function globalErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: AppError, req: Request, res: Response, _next: NextFunction): void => {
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
