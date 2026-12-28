/**
 * @module routes/search.ts
 * @description Public FTS5 Full-Text Search API (/api/v1/search?q=...) and the signed-in admin
 * global search behind the command palette (/api/v1/search/admin?q=...).
 */

import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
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

  router.get('/', createRateLimiter({ name: 'search', max: () => getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = Number.parseInt(String(req.query.limit ?? '20'), 10) || 20;
    const connection = getDatabase(getDbPath());
    const items = await searchPublished(connection, q, limit);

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
