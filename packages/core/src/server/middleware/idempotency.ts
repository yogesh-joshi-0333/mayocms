/**
 * @module middleware/idempotency.ts
 * @description `Idempotency-Key` support for signed-in `/api/v1` writes (task 141).
 *
 * A retry with the same key and the same request replays the stored answer
 * (`Idempotency-Replayed: true`) instead of running the write twice; the
 * same key with a different request answers 422 `IDEMPOTENCY_KEY_REUSED`,
 * and a copy that arrives while the first still runs answers 409
 * `IDEMPOTENCY_IN_PROGRESS`. Records live 24 hours and are scoped to the
 * signed-in user (and application password), so one actor can never replay
 * another's answer. Anonymous requests, sign-in/setup endpoints, payment
 * webhooks (they de-duplicate by event id) and file uploads are never
 * stored. Answers that set a cookie, carry `Cache-Control: no-store`
 * (a shown-once secret, a privacy export), fail with 5xx, or refuse the
 * caller (401/403/408/429) are not stored either, so a retry after
 * fixing the cause really runs and a no-store body never reaches the
 * database (or a backup of it).
 */

import { join } from 'node:path';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { optionalAuth } from './auth.js';
import {
  abandonIdempotentRequest,
  beginIdempotentRequest,
  completeIdempotentRequest,
  isValidIdempotencyKey,
  MAX_IDEMPOTENCY_RESPONSE_BYTES,
} from '../services/http/idempotency.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXCLUDED = /^\/api\/v1\/(auth|setup)(\/|$)|^\/api\/v1\/payments\/(webhooks|gateways)(\/|$)/i;
const NOT_STORED = new Set([401, 403, 408, 429]);

function errorBody(code: string, message: string, httpStatus: number) {
  return { success: false, error: { code, message, httpStatus }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } };
}

export function idempotencyMiddleware(): RequestHandler {
  const auth = optionalAuth();
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.headers['idempotency-key'];
    if (key === undefined || !MUTATING.has(req.method)) return next();
    const pathname = req.originalUrl.split('?')[0] ?? '';
    if (EXCLUDED.test(pathname)) return next();
    if ((req.headers['content-type'] ?? '').toLowerCase().startsWith('multipart/')) return next();
    if (!isValidIdempotencyKey(key)) {
      res.status(400).json(errorBody('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 1-255 characters of letters, digits, ".", "_", ":" or "-", starting with a letter or digit.', 400));
      return;
    }
    // Resolve who is asking first: only a signed-in actor gets a stored answer.
    auth(req, res, (authErr?: unknown) => {
      if (authErr) return next(authErr as Error);
      if (res.headersSent) return;
      const session = req.userSession;
      if (!session) return next();
      void (async () => {
        const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
        const { db } = getDatabase(dbPath);
        const scope = session.appPasswordId
          ? `user:${session.user.id}:app-password:${session.appPasswordId}`
          : `user:${session.user.id}`;
        const begun = await beginIdempotentRequest(db, {
          scope,
          key,
          method: req.method,
          path: req.originalUrl,
          body: req.body ?? null,
          ifMatch: typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : undefined,
        });
        if (begun.kind === 'mismatch') {
          res.status(422).json(errorBody('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request. Use a new key for a new write.', 422));
          return;
        }
        if (begun.kind === 'in_progress') {
          res.set('Retry-After', '1');
          res.status(409).json(errorBody('IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still running. Retry shortly to get its answer.', 409));
          return;
        }
        if (begun.kind === 'replay') {
          res.set('Idempotency-Replayed', 'true');
          // The stored answer was built for this signed-in actor; a shared
          // cache must never keep or re-serve it.
          res.set('Cache-Control', 'private, no-store');
          if (begun.contentType) res.set('Content-Type', begun.contentType);
          res.status(begun.status).send(replayBody(req, begun.body));
          return;
        }
        captureAnswer(req, res, async (status, body, contentType) => {
          const storable =
            body !== null &&
            status >= 200 && status < 500 && !NOT_STORED.has(status) && !res.getHeader('set-cookie') &&
            !hasNoStoreDirective(res) &&
            Buffer.byteLength(body, 'utf8') <= MAX_IDEMPOTENCY_RESPONSE_BYTES;
          if (storable) await completeIdempotentRequest(db, begun.id, { status, body, contentType });
          else await abandonIdempotentRequest(db, begun.id);
        });
        next();
      })().catch(next);
    });
  };
}

/** True when the answer forbids storing it (`Cache-Control: no-store`, any case or position). */
function hasNoStoreDirective(res: Response): boolean {
  const header = res.getHeader('cache-control');
  const value = Array.isArray(header) ? header.join(',') : String(header ?? '');
  return value
    .split(',')
    .some((directive) => directive.trim().toLowerCase().split('=')[0]?.trim() === 'no-store');
}

/** The stored body, with this request's id in the envelope meta when it has one. */
function replayBody(req: Request, body: string): string {
  const requestId = (req as Request & { requestId?: string }).requestId;
  if (!requestId) return body;
  try {
    const parsed = JSON.parse(body) as { meta?: Record<string, unknown> };
    if (parsed && typeof parsed === 'object' && parsed.meta && typeof parsed.meta === 'object') {
      parsed.meta = { ...parsed.meta, requestId };
      return JSON.stringify(parsed);
    }
  } catch {
    // Not JSON: replay exactly as stored.
  }
  return body;
}

/**
 * Records the answer before it is sent, so a retry that arrives the moment
 * this response lands already finds the stored record. A recording failure
 * never blocks or changes the answer itself.
 */
function captureAnswer(
  _req: Request,
  res: Response,
  record: (status: number, body: string | null, contentType: string | null) => Promise<void>
): void {
  const chunks: Buffer[] = [];
  let collectedBytes = 0;
  let oversized = false;
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => Response;
  const collect = (chunk: unknown, encoding: unknown): void => {
    if (oversized || chunk === undefined || chunk === null || typeof chunk === 'function') return;
    let buf: Buffer | null = null;
    if (Buffer.isBuffer(chunk)) buf = chunk;
    else if (typeof chunk === 'string') buf = Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
    else if (chunk instanceof Uint8Array) buf = Buffer.from(chunk);
    if (!buf) return;
    collectedBytes += buf.length;
    // An answer too large to store must not be buffered whole in memory on
    // its way out; past the cap the capture is dropped and the key freed.
    if (collectedBytes > MAX_IDEMPOTENCY_RESPONSE_BYTES) {
      oversized = true;
      chunks.length = 0;
      return;
    }
    chunks.push(buf);
  };
  res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    collect(chunk, encoding);
    return write(chunk, encoding, callback);
  }) as Response['write'];
  let recorded = false;
  res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown) => {
    collect(chunk, encoding);
    if (recorded) return end(chunk, encoding, callback);
    recorded = true;
    const body = oversized ? null : Buffer.concat(chunks).toString('utf8');
    const contentType = res.getHeader('content-type');
    void record(res.statusCode, body, typeof contentType === 'string' ? contentType : null)
      .catch(() => undefined)
      .finally(() => end(chunk, encoding, callback));
    return res;
  }) as Response['end'];
}
