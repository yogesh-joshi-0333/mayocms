/**
 * @module routes/embed.ts
 * @description oEmbed lookup for the editor (task 72): given a pasted YouTube, Vimeo or
 * Spotify link, answer with the normalised embed URL plus the provider's title/author/
 * thumbnail. Only allow-listed providers are ever fetched, on fixed provider hosts with
 * the validated id alone (see oembedEndpointFor), redirects are refused, the answer is
 * size-bounded and cached. Anything else is refused so the editor inserts a plain link.
 * Signed-in editors only, rate-limited per user: this is an authoring helper, not a
 * public proxy, and must not become an outbound-fetch amplifier.
 */

import { Router, type Request, type Response } from 'express';
import { API_VERSION } from '../http/api-version.js';
import { requireAnyPermission } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { normalizeEmbedUrl, oembedEndpointFor, parseOembedResponse, type OembedInfo } from '../services/content/embeds.js';

const CACHE_MS = 24 * 60 * 60 * 1000;
/** A provider outage must not hide titles for a day: failures retry after minutes. */
const NEGATIVE_CACHE_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_BODY_BYTES = 100_000;
const cache = new Map<string, { at: number; info: OembedInfo | null }>();
const inFlight = new Map<string, Promise<OembedInfo | null>>();

/**
 * Fetches one fixed-host oEmbed endpoint. Redirects are refused (a 3xx is not
 * followed anywhere), only a JSON answer is read, and reading stops at
 * MAX_BODY_BYTES instead of buffering an unbounded provider response.
 * Exported for tests.
 */
export async function fetchOembed(endpoint: string): Promise<OembedInfo | null> {
  const res = await fetch(endpoint, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) return null;
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.includes('application/json') && !contentType.includes('+json')) return null;
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return null;
  if (!res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return parseOembedResponse(JSON.parse(text) as unknown);
}

async function lookupOembed(cacheKey: string, endpoint: string): Promise<OembedInfo | null> {
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < (hit.info ? CACHE_MS : NEGATIVE_CACHE_MS)) return hit.info;
  // Concurrent inserts of the same link share one outbound fetch.
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const job = (async () => {
    let info: OembedInfo | null;
    try {
      info = await fetchOembed(endpoint);
    } catch {
      info = null; // Provider outage: the embed URL alone is still a useful answer.
    }
    cache.delete(cacheKey);
    // Evict the oldest entry, never the whole cache (a clear would let churn force refetches).
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(cacheKey, { at: Date.now(), info });
    return info;
  })();
  inFlight.set(cacheKey, job);
  try {
    return await job;
  } finally {
    inFlight.delete(cacheKey);
  }
}

export function embedRouter(): Router {
  const router = Router();
  const guard = requireAnyPermission(['posts:create', 'posts:update']);
  // Each cache miss is an outbound fetch: pace it per signed-in user, not just per IP.
  const limiter = createRateLimiter({
    name: 'embed-oembed',
    max: 30,
    windowMs: 60_000,
    key: (req) => (req.userSession ? `user:${req.userSession.user.id}` : (req.ip ?? 'unknown')),
  });

  // GET /api/v1/embed?url= — oEmbed title/author/thumbnail for an allow-listed embed link.
  router.get('/', guard, limiter, async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
    res.setHeader('Cache-Control', 'private, no-store');
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const embed = normalizeEmbedUrl(url);
    if (!embed) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'EMBED_NOT_ALLOWED',
          message: 'Only YouTube, Vimeo, Spotify, Google Maps and OpenStreetMap links can be embedded. Other links stay plain links.',
          httpStatus: 400,
        },
        meta,
      });
    }
    const endpoint = oembedEndpointFor(url);
    const info = endpoint ? await lookupOembed(embed.url, endpoint) : null;
    return res.status(200).json({
      success: true,
      data: {
        provider: embed.provider,
        embedUrl: embed.url,
        title: info?.title ?? null,
        authorName: info?.authorName ?? null,
        providerName: info?.providerName ?? null,
        thumbnailUrl: info?.thumbnailUrl ?? null,
      },
      meta,
    });
  });

  return router;
}
