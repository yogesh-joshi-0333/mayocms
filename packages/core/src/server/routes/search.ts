/**
 * @module routes/search.ts
 * @description Public FTS5 Full-Text Search API (/api/v1/search?q=...), title suggestions for
 * a search box (/api/v1/search/suggest?q=...) and the signed-in admin global search behind
 * the command palette (/api/v1/search/admin?q=...). Public answers only ever name published,
 * public posts, each with its canonical path so a theme or app need not guess the address.
 */

import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase, schemaFor } from '../db/client.js';
import { execAll } from '../db/async-adapter.js';
import { inArray } from 'drizzle-orm';
import { postPublicPath } from '../services/content/redirect-service.js';
import { requireAuth } from '../middleware/auth.js';
import { searchPublished } from '../services/content/search-service.js';
import { adminSearch } from '../services/content/admin-search.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';

const AdminSearchQuerySchema = z.object({
  q: z.string().trim().max(100).optional().default(''),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export function searchRouter(): Router {
  const router = Router();

  const searchLimit = createRateLimiter({ name: 'search', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 });

  // One validated query word for both public routes; anything else is a plain 400, not a search.
  const readQuery = (req: Request, res: Response): string | null => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length > 200) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Search word must be at most 200 characters.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return null;
    }
    return q;
  };

  // Hits enriched with the post's type, excerpt, date and canonical path (the MySQL/PostgreSQL
  // engines return only id/title/slug; the FTS snippet rides along where there is one).
  const enrich = async (hits: Awaited<ReturnType<typeof searchPublished>>) => {
    if (hits.length === 0) return [];
    const { db } = getDatabase(getDbPath());
    const { posts } = schemaFor(db);
    const rows = await execAll(
      db
        .select({
          id: posts.id,
          postTypeSlug: posts.postTypeSlug,
          slug: posts.slug,
          excerpt: posts.excerpt,
          publishedAt: posts.publishedAt,
        })
        .from(posts)
        .where(inArray(posts.id, hits.map((h) => h.id)))
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return hits.flatMap((hit) => {
      const row = byId.get(hit.id);
      if (!row) return [];
      return [
        {
          id: hit.id,
          title: hit.title,
          slug: row.slug,
          postType: row.postTypeSlug,
          path: postPublicPath(row.postTypeSlug, row.slug),
          excerpt: row.excerpt,
          publishedAt: row.publishedAt,
          ...(hit.snippet ? { snippet: hit.snippet } : {}),
        },
      ];
    });
  };

  router.get('/', searchLimit, async (req: Request, res: Response) => {
    const q = readQuery(req, res);
    if (q === null) return;
    // A present limit/offset that is not a whole number in range is a wrong
    // filter (400), not a silent default to a different page size.
    const whole = (value: unknown, min: number): number | null | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
      const n = Number(value);
      return n >= min ? n : null;
    };
    const limitRaw = whole(req.query.limit, 1);
    const offsetRaw = whole(req.query.offset, 0);
    if (limitRaw === null || offsetRaw === null) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'limit must be a positive whole number and offset a whole number of 0 or more.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const limit = Math.min(50, limitRaw ?? 20);
    // Paging reads limit+offset ranked hits (engines cap at 100), so offset is capped with it.
    const offset = Math.min(100 - limit, offsetRaw ?? 0);
    const connection = getDatabase(getDbPath());
    const hits = q ? await searchPublished(connection, q, limit + offset + 1) : [];
    const items = await enrich(hits.slice(offset, offset + limit));

    res.status(200).json({
      success: true,
      data: { query: q, items, limit, offset, hasNextPage: hits.length > offset + limit },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // GET /api/v1/search/suggest?q= — up to 8 titles for a search box, same public-only rule.
  router.get('/suggest', searchLimit, async (req: Request, res: Response) => {
    const q = readQuery(req, res);
    if (q === null) return;
    const connection = getDatabase(getDbPath());
    const hits = q.length >= 2 ? await searchPublished(connection, q, 8) : [];
    const items = (await enrich(hits)).map(({ title, path, postType }) => ({ title, path, postType }));
    res.status(200).json({
      success: true,
      data: { query: q, items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // GET /api/v1/search/admin?q= — admin command palette search: Content, Users (users:manage only) and Media groups, filtered on the server by what the signed-in user may read, at most 8 per group.
  router.get('/admin', requireAuth(), async (req: Request, res: Response) => {
    const parsed = AdminSearchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Search word must be a single text value of at most 100 characters.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const groups = await adminSearch(db, req.userSession!.user, parsed.data.q);
    // The answer depends on who asked, so no shared cache may keep it.
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: { query: parsed.data.q, groups },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
