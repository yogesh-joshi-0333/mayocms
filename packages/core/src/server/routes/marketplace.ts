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
import { getEnvConfig } from '../config/env.js';
import {
  checkInstalledUpdates,
  claimedSigner,
  fetchMarketplaceCatalog,
  installOrUpdateFromMarketplace,
  MarketplaceError,
  removeLicence,
} from '../services/marketplace/marketplace-service.js';
import { LICENCE_KEY_PATTERN, licensedIds } from '../services/marketplace/licences.js';
import { API_VERSION } from '../http/api-version.js';

const InstallSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['plugin', 'theme']),
  /** For paid items. Stored after a successful install and reused for updates. */
  licenceKey: z.string().trim().regex(LICENCE_KEY_PATTERN).optional(),
  /** Install an older version over a newer one (refused unless set). */
  allowDowngrade: z.boolean().optional(),
});

const LicenceParams = InstallSchema.pick({ slug: true, kind: true });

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
      const { db } = getDatabase(getDbPath());
      const licensed = await licensedIds(db, getBaseDir(), getEnvConfig().MARKETPLACE_URL);
      const items = (await fetchMarketplaceCatalog()).map((item) => ({
        ...item,
        signedBy: claimedSigner(item),
        // Only whether a key is stored; the key itself is never sent to the browser.
        licensed: licensed.has(`${item.kind}:${item.slug}`),
      }));
      res.status(200).json({
        success: true,
        data: { items },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const result = await installOrUpdateFromMarketplace(db, parsed.data.slug, parsed.data.kind, getBaseDir(), {
        licenceKey: parsed.data.licenceKey,
        allowDowngrade: parsed.data.allowDowngrade,
        // A theme with server code or scripts: super-admin only, as for the upload.
        allowServerCode: req.userSession?.user.roleId === 'super-admin',
      });
      res.status(201).json({
        success: true,
        data: result,
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof MarketplaceError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      next(err);
    }
  });

  router.delete('/licences/:kind/:slug', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = LicenceParams.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid licence request.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const data = await removeLicence(db, parsed.data.slug, parsed.data.kind, getBaseDir());
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
