/**
 * @module routes/marketplace.ts
 * @description Plugin & Theme Marketplace catalog, update check, and install API (/api/v1/marketplace).
 */

import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { requirePermission } from '../middleware/auth.js';
import { getSiteDir } from '../config/paths.js';
import {
  checkInstalledUpdates,
  claimedSigner,
  fetchMarketplaceCatalog,
  installOrUpdateFromMarketplace,
  MarketplaceError,
} from '../services/marketplace/marketplace-service.js';

const InstallSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['plugin', 'theme']),
});

function getBaseDir(): string {
  return getSiteDir();
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'mayo.db');
}

export function marketplaceRouter(): Router {
  const router = Router();

  router.get('/catalog', requirePermission('plugins:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const items = (await fetchMarketplaceCatalog()).map((item) => ({ ...item, signedBy: claimedSigner(item) }));
      res.status(200).json({
        success: true,
        data: { items },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      next(err);
    }
  });

  router.get('/updates', requirePermission('plugins:manage'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const updates = await checkInstalledUpdates(db, getBaseDir());
      res.status(200).json({
        success: true,
        data: { items: updates },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      next(err);
    }
  });

  router.post('/install', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = InstallSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid marketplace install request.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const result = await installOrUpdateFromMarketplace(db, parsed.data.slug, parsed.data.kind, getBaseDir());
      res.status(201).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      next(err);
    }
  });

  return router;
}
