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
import { checkInstalledUpdates,
  claimedSigner,
  fetchCatalogDocument,
  installOrUpdateFromMarketplace,
  MarketplaceError,
  removeLicence, fetchMarketplaceCatalog } from '../services/marketplace/marketplace-service.js';
import { LICENCE_KEY_PATTERN, licensedIds } from '../services/marketplace/licences.js';
import { API_VERSION } from '../http/api-version.js';
import { sendPagedItems } from '../http/respond.js';
import { answerNotModified } from '../http/etag.js';
import { publicRouteCache } from '../services/cache/route-cache.js';

const InstallSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['plugin', 'theme']),
  /** For paid items. Stored after a successful install and reused for updates. */
  licenceKey: z.string().trim().regex(LICENCE_KEY_PATTERN).optional(),
  /** Install an older version over a newer one (refused unless set). */
  allowDowngrade: z.boolean().optional(),
}).strict();

const LicenceParams = InstallSchema.pick({ slug: true, kind: true });

function getBaseDir(): string {
  return getSiteDir();
}

function getDbPath(): string {
  return process.env.DATABASE_PATH ?? join(getBaseDir(), 'data', 'mayo.db');
}

type Detail = { path: string; message: string };

function sendValidationError(res: Response, message: string, details: Detail[]): void {
  res.status(400).json({
    success: false,
    error: { code: 'VALIDATION_ERROR', message, details, httpStatus: 400 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

const issueDetails = (error: z.ZodError): Detail[] =>
  error.issues.map((i) => ({ path: i.path.join('.') || '(body)', message: i.message }));

/**
 * The optional `?kind=plugin|theme` filter of the catalogue and update list.
 * Anything else — an unknown parameter, a repeated `kind`, another value — is
 * refused with details instead of silently returning the unfiltered list.
 * Returns undefined when the answer has already been sent.
 */
function kindFilter(req: Request, res: Response): 'plugin' | 'theme' | null | undefined {
  const details: Detail[] = [];
  for (const key of Object.keys(req.query)) {
    if (key !== 'kind') details.push({ path: key, message: `Unknown query parameter '${key}'. Only 'kind' is supported.` });
  }
  const kind = req.query.kind;
  if (kind !== undefined && kind !== 'plugin' && kind !== 'theme') {
    details.push({ path: 'kind', message: "Query parameter 'kind' must be given once, as 'plugin' or 'theme'." });
  }
  if (details.length > 0) {
    sendValidationError(res, 'Invalid marketplace query.', details);
    return undefined;
  }
  return (kind as 'plugin' | 'theme' | undefined) ?? null;
}

/** Refuses a body or query on a route that takes neither, before anything changes. */
function refuseUnexpectedInput(req: Request, res: Response, allowBody: boolean): boolean {
  const details: Detail[] = Object.keys(req.query).map((key) => ({
    path: key,
    message: `Unknown query parameter '${key}'.`,
  }));
  if (!allowBody) {
    const body = req.body as unknown;
    if (body && typeof body === 'object') {
      for (const key of Object.keys(body)) details.push({ path: key, message: `Unexpected field '${key}'.` });
    } else if (body !== undefined && body !== null && body !== '') {
      details.push({ path: '(body)', message: 'This request takes no body.' });
    }
  }
  if (details.length === 0) return false;
  sendValidationError(res, 'Unexpected input.', details);
  return true;
}

export function marketplaceRouter(): Router {
  const router = Router();

  router.get('/catalog', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const kind = kindFilter(req, res);
    if (kind === undefined) return;
    try {
      const { db } = getDatabase(getDbPath());
      const licensed = await licensedIds(db, getBaseDir(), getEnvConfig().MARKETPLACE_URL);
      const items = (await fetchMarketplaceCatalog())
        .filter((item) => kind === null || item.kind === kind)
        .map((item) => ({
          ...item,
          signedBy: claimedSigner(item),
          // Only whether a key is stored; the key itself is never sent to the browser.
          licensed: licensed.has(`${item.kind}:${item.slug}`),
        }));
      // The answer names which items this site is licensed for: private, revalidate.
      res.setHeader('Cache-Control', 'private, no-cache');
      if (answerNotModified(req, res, { items })) return;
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

  router.get('/updates', requirePermission('plugins:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const kind = kindFilter(req, res);
    if (kind === undefined) return;
    try {
      const { db } = getDatabase(getDbPath());
      const updates = (await checkInstalledUpdates(db, getBaseDir())).filter((item) => kind === null || item.kind === kind);
      res.setHeader('Cache-Control', 'private, no-cache');
      if (answerNotModified(req, res, { items: updates })) return;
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
    if (refuseUnexpectedInput(req, res, true)) return;
    const parsed = InstallSchema.safeParse(req.body);
    if (!parsed.success) {
      sendValidationError(res, 'Invalid marketplace install request.', issueDetails(parsed.error));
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
      // Installing over a running plugin switches it off (fresh consent is
      // needed) and replacing a theme changes its files: cached pages are stale.
      publicRouteCache.invalidateAll();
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
    if (refuseUnexpectedInput(req, res, false)) return;
    const parsed = LicenceParams.safeParse(req.params);
    if (!parsed.success) {
      sendValidationError(res, 'Invalid licence request.', issueDetails(parsed.error));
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
