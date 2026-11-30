/**
 * @module middleware/rate-limit.ts
 * @description Small in-memory fixed-window rate limiter shared by public endpoints
 * (comments, forms, passkeys, setup, search, password reset).
 *
 * Keys use `req.ip`, so behind a reverse proxy set TRUST_PROXY (see config/env.ts);
 * otherwise every visitor shares the proxy's IP. State is per process (single instance).
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

interface WindowEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /** Bucket name; separate endpoints get separate budgets. */
  name: string;
  /** Maximum requests per window per client. 0 disables the limiter. */
  max: number;
  windowMs: number;
  /** Maximum tracked clients before old windows are pruned (memory bound). */
  maxKeys?: number;
}

const registry = new Set<Map<string, WindowEntry>>();

/** Clears every limiter's state (tests). */
export function resetRateLimiters(): void {
  for (const store of registry) store.clear();
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const store = new Map<string, WindowEntry>();
  registry.add(store);
  const maxKeys = options.maxKeys ?? 10_000;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (options.max <= 0) {
      next();
      return;
    }
    const now = Date.now();
    const key = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      if (!entry && store.size >= maxKeys) {
        for (const [k, v] of store) if (v.resetAt <= now) store.delete(k);
        // Still full: evict the oldest key so memory stays bounded.
        if (store.size >= maxKeys) {
          const oldest = store.keys().next().value;
          if (oldest !== undefined) store.delete(oldest);
        }
      }
      entry = { count: 0, resetAt: now + options.windowMs };
      store.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: `Too many requests. Please try again in ${retryAfter} seconds.`,
          httpStatus: 429,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }
    next();
  };
}

/**
 * Parses TRUST_PROXY into an Express `trust proxy` value.
 * "" / "false" → false (default: use the socket address)
 * "true"       → true (trust all proxies; only when the app is never reachable directly)
 * "1", "2"…    → number of proxy hops to trust
 * anything else → passed through (IP / CIDR list or presets like "loopback")
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const value = (raw ?? '').trim();
  if (value === '' || value.toLowerCase() === 'false') return false;
  if (value.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
