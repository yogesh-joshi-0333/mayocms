/**
 * @module routes/embed.ts
 * @description oEmbed lookup for the editor (task 72): given a pasted YouTube, Vimeo or
 * Spotify link, answer with the normalised embed URL plus the provider's title/author/
 * thumbnail. Only allow-listed providers are ever fetched, on fixed provider hosts with
 * the validated id alone (see oembedEndpointFor), redirects are refused, and the answer
 * is cached for a day. Anything else is refused so the editor inserts a plain link.
 * Signed-in editors only: this is an authoring helper, not a public proxy.
 */

import { Router, type Request, type Response } from 'express';
import { API_VERSION } from '../http/api-version.js';
import { requireAnyPermission } from '../middleware/auth.js';
import { normalizeEmbedUrl, oembedEndpointFor, parseOembedResponse, type OembedInfo } from '../services/content/embeds.js';

const CACHE_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const cache = new Map<string, { at: number; info: OembedInfo | null }>();

async function fetchOembed(endpoint: string): Promise<OembedInfo | null> {
  const res = await fetch(endpoint, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) return null;
  const text = (await res.text()).slice(0, 100_000);
  return parseOembedResponse(JSON.parse(text) as unknown);
}

export function embedRouter(): Router {
  const router = Router();
  const guard = requireAnyPermission(['posts:create', 'posts:update']);

  // GET /api/v1/embed?url= — oEmbed title/author/thumbnail for an allow-listed embed link.
  router.get('/', guard, async (req: Request, res: Response) => {
    const meta = { timestamp: new Date().toISOString(), version: API_VERSION };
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
    let info: OembedInfo | null = null;
    if (endpoint) {
      const hit = cache.get(embed.url);
      if (hit && Date.now() - hit.at < CACHE_MS) {
        info = hit.info;
      } else {
        try {
          info = await fetchOembed(endpoint);
        } catch {
          info = null; // Provider outage: the embed URL alone is still a useful answer.
        }
        if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
        cache.set(embed.url, { at: Date.now(), info });
      }
    }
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
