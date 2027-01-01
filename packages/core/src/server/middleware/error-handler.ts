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
import { API_VERSION } from '../http/api-version.js';
import { knownDatabaseError } from '../db/database-url.js';
import { redactUrl } from '../logger.js';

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

interface ClientError {
  httpStatus: number;
  code: string;
  message: string;
}

/**
 * Errors caused by the request itself (scan B16): bad JSON or a body over the limit
 * (body-parser), a file over the upload limit or an unexpected field (multer), or any
 * other http-errors error marked `expose` with a 4xx status. Returns null for real
 * server errors.
 */
export function toClientError(err: unknown): ClientError | null {
  const e = err as { type?: string; name?: string; code?: string; status?: number; statusCode?: number; expose?: boolean; message?: string } | null;
  if (!e || typeof e !== 'object') return null;
  // A broken % code in the address, like /posts/%E0%A4%A.
  if (err instanceof URIError) {
    return { httpStatus: 400, code: 'BAD_ADDRESS', message: 'The address holds a broken % code. Check the link.' };
  }
  if (e.type === 'entity.parse.failed') {
    return { httpStatus: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' };
  }
  if (e.type === 'entity.too.large') {
    return { httpStatus: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' };
  }
  if (e.name === 'MulterError') {
    if (e.code === 'LIMIT_FILE_SIZE') {
      return { httpStatus: 413, code: 'FILE_TOO_LARGE', message: 'The file is larger than the upload limit.' };
    }
    return { httpStatus: 400, code: 'INVALID_UPLOAD', message: String(e.message ?? 'Invalid upload.') };
  }
  const status = e.status ?? e.statusCode;
  if (e.expose === true && typeof status === 'number' && status >= 400 && status < 500) {
    return { httpStatus: status, code: 'BAD_REQUEST', message: String(e.message ?? 'Bad request.') };
  }
  return null;
}

/** Trouble on the server itself that the owner can put right: said in plain words, without paths or addresses. */
function serverTrouble(err: AppError): ClientError | null {
  const cause = err.cause;
  const code = String(err.code ?? (cause as { code?: unknown } | undefined)?.code ?? '');
  if (/^SQLITE_BUSY/.test(code)) return { httpStatus: 503, code: 'DATABASE_BUSY', message: 'The database is busy. Please try again in a moment.' };
  if (code === 'ENOSPC' || code === 'SQLITE_FULL') return { httpStatus: 507, code: 'DISK_FULL', message: 'The disk of the server is full. Free some space, then try again.' };
  if (/^(EACCES|EPERM|EROFS|ENOTDIR|SQLITE_READONLY.*)$/.test(code)) return { httpStatus: 500, code: 'FOLDER_NOT_WRITABLE', message: 'Mayo may not write to its own folder on the server. Check the permissions of the site folder.' };
  if (/^Failed query/.test(err.message) && knownDatabaseError(cause)) return { httpStatus: 503, code: 'DATABASE_UNAVAILABLE', message: 'The database does not answer. Please try again in a moment.' };
  return null;
}

function wantsPage(req: Request): boolean {
  const isApi = /^\/(?:api|wp-json|admin)(?:\/|$)/.test(req.path);
  return !isApi && (req.headers.accept ?? '').includes('text/html') && (req.method === 'GET' || req.method === 'HEAD');
}

function sendErrorPage(res: Response, httpStatus: number, advice: string): void {
  const title = httpStatus >= 500 ? 'Something went wrong' : 'That page could not be shown';
  const safe = advice.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  res
    .status(httpStatus)
    .set('X-Robots-Tag', 'noindex, follow')
    .set('Cache-Control', 'no-store')
    .type('text/html')
    .send(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${httpStatus} — ${title}</title></head><body><main><h1>${title}</h1>` +
        `<p>${safe} You can also go to the <a href="/">home page</a>.</p></main></body></html>`
    );
}

export function globalErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: AppError, req: Request, res: Response, next: NextFunction): void => {
    // The answer has already started: a second one would throw. Log it and let
    // Express close the connection.
    if (res.headersSent) {
      logger.error({ err, method: req.method, url: redactUrl(req.originalUrl) }, `Request error after the answer started: ${err.message}`);
      next(err);
      return;
    }

    // A native addon (better-sqlite3, argon2, sharp) compiled for another Node.js version.
    // Common after switching Node versions; tell the operator how to fix it.
    if (isNativeModuleMismatch(err)) {
      logger.error({ err }, NATIVE_MODULE_MISMATCH_MESSAGE);
      res.status(500).json({
        success: false,
        error: { code: 'NATIVE_MODULE_MISMATCH', message: NATIVE_MODULE_MISMATCH_MESSAGE, httpStatus: 500 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // A client mistake: answer 4xx and log at warn so it does not fill the error log.
    const clientError = err.httpStatus === undefined ? toClientError(err) : null;
    if (clientError) {
      logger.warn(
        { method: req.method, url: redactUrl(req.originalUrl), statusCode: clientError.httpStatus, code: clientError.code },
        `Client error: ${clientError.message}`
      );
      if (wantsPage(req)) {
        sendErrorPage(res, clientError.httpStatus, clientError.message);
        return;
      }
      res.status(clientError.httpStatus).json({
        success: false,
        error: clientError,
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const trouble = err.httpStatus === undefined ? serverTrouble(err) : null;
    const httpStatus = trouble?.httpStatus ?? err.httpStatus ?? 500;
    const code = trouble?.code ?? err.code ?? 'INTERNAL_SERVER_ERROR';

    // Log internal error details (never sent to client). A refused request (4xx) is not a fault: no stack, no error level.
    logger[httpStatus >= 500 ? 'error' : 'warn'](
      {
        ...(httpStatus >= 500 ? { err } : {}),
        method: req.method,
        url: redactUrl(req.originalUrl),
        statusCode: httpStatus,
        code,
      },
      `Request error: ${err.message}`
    );

    // A person opening a public page gets a readable page, not JSON (task 119): same status,
    // noindex, never cached, and no error detail. API/admin callers keep the JSON shape below.
    if (wantsPage(req)) {
      sendErrorPage(res, httpStatus, 'Please try again in a moment.');
      return;
    }

    // Canonical error response — never expose stack traces
    res.status(httpStatus).json({
      success: false,
      error: {
        code,
        message:
          httpStatus >= 500
            ? trouble?.message ?? 'An internal server error occurred. Please try again later.'
            : err.message,
        httpStatus,
      },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
      },
    });
  };
}
