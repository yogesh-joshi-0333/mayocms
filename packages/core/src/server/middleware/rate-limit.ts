/**
 * @module middleware/rate-limit.ts
 * @description Small fixed-window rate limiter shared by public endpoints
 * (comments, forms, passkeys, setup, search, password reset).
 *
 * Keys use `req.ip`, so behind a reverse proxy set TRUST_PROXY (see config/env.ts);
 * otherwise every visitor shares the proxy's IP. Counters are per process unless
 * MAYO_SHARED_STATE=db (see services/shared/shared-state.ts).
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getSharedState, memorySharedState } from '../services/shared/shared-state.js';
import { getEnvConfig } from '../config/env.js';
import { API_VERSION } from '../http/api-version.js';

export interface RateLimitOptions {
  /** Bucket name; separate endpoints get separate budgets. */
  name: string;
  /** Maximum requests per window per client; a function when it can change while Mayo runs. 0 disables the limiter. */
  max: number | (() => number);
  windowMs: number;
}

/** Clears every limiter's in-memory state (tests). */
export function resetRateLimiters(): void {
  memorySharedState.clear('rl:');
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const max = typeof options.max === 'function' ? options.max() : options.max;
    if (max <= 0) {
      next();
      return;
    }
    const now = Date.now();
    const key = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const { count, resetAt } = await getSharedState().hit(`rl:${options.name}`, key, options.windowMs, now);

    if (count > max) {
      const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: `Too many requests. Please try again in ${retryAfter} seconds.`,
          httpStatus: 429,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    next();
  };
}

/**
 * Named rate-limit policies, so routes pick a budget by intent instead of repeating numbers.
 * `public-write` follows PUBLIC_RATE_LIMIT_MAX, `search` follows SEARCH_RATE_LIMIT_MAX, `sensitive`
 * is a fixed small budget for expensive or abuse-prone endpoints. Sign-in has its own per-account
 * lockout (LOGIN_RATE_LIMIT_MAX, 15 minutes; `mayo user:unlock <username>` clears it).
 */
export const RATE_LIMIT_POLICIES = {
  'public-write': { max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 },
  search: { max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 },
  sensitive: { max: () => 5, windowMs: 60_000 },
} as const;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

export function createPolicyLimiter(policy: RateLimitPolicyName, name: string = policy): RequestHandler {
  const p = RATE_LIMIT_POLICIES[policy];
  return createRateLimiter({ name, max: p.max, windowMs: p.windowMs });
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
