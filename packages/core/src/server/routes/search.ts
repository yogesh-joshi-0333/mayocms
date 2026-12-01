/**
 * @module routes/search.ts
 * @description Public FTS5 Full-Text Search API (/api/v1/search?q=...).
 */

import { createRateLimiter } from '../middleware/rate-limit.js';
import { getEnvConfig } from '../config/env.js';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { searchPublishedFts } from '../services/content/search-service.js';
import { getSiteDir } from '../config/paths.js';

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export function searchRouter(): Router {
  const router = Router();

  router.get('/', createRateLimiter({ name: 'search', max: getEnvConfig().SEARCH_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = Number.parseInt(String(req.query.limit ?? '20'), 10) || 20;
    const connection = getDatabase(getDbPath());
    const items = connection.dialect === 'postgres'
      ? await connection.postgres!.searchPostsTsvector(q, limit)
      : searchPublishedFts(connection.sqlite!, q, limit);

    res.status(200).json({
      success: true,
      data: { query: q, items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  return router;
}
