/**
 * @module request-id.ts
 * @description Gives every request an id (X-Request-Id) and stamps the REST envelope.
 * Reuses a well-formed incoming id, else makes a new one. Adds X-Mayo-Version, and for
 * JSON envelopes (`{ success, meta }`) sets meta.requestId and meta.version, so every
 * /api/v1 response carries the same id as its header (API-VER-001, API-ENV-001).
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { API_VERSION } from '../http/api-version.js';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestId(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
    (req as Request & { requestId?: string }).requestId = id;
    res.setHeader('X-Request-Id', id);
    res.setHeader('X-Mayo-Version', API_VERSION);
    const json = res.json.bind(res);
    res.json = (body?: unknown): Response => {
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const env = body as { success?: unknown; meta?: unknown };
        if (typeof env.success === 'boolean' && env.meta && typeof env.meta === 'object' && !Array.isArray(env.meta)) {
          env.meta = { ...(env.meta as Record<string, unknown>), version: API_VERSION, requestId: id };
        }
      }
      return json(body);
    };
    next();
  };
}
