import { plainValidationMessage } from '../http/validation-message.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDbPath } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { pageParams, paginate, sendError, sendOk, setPaginationLinks } from '../http/respond.js';
import { answerNotModified, etagOf, etagStrongMatches } from '../http/etag.js';
import { applyFields, parseFields, parseSort } from '../http/sparse-fields.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import {
  clearAllNotFound,
  clearNotFound,
  countRedirects,
  createRedirect,
  deleteRedirect,
  exportRedirectsCsv,
  getRedirect,
  REDIRECT_SORT_FIELDS,
  importRedirectsCsv,
  listNotFound,
  listRedirects,
  RedirectError,
  updateRedirect,
} from '../services/content/redirect-service.js';

const StatusCodeSchema = z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308), z.literal(410)]);

const CreateRedirectSchema = z.object({
  fromPath: z.string().trim().min(1).max(300),
  // Left out (or empty) for 410 Gone, which has no target.
  toUrl: z.string().trim().max(1000).optional(),
  statusCode: StatusCodeSchema.default(301),
  // True: fromPath is an anchored pattern (^/old/(.*)$) and toUrl may reuse captures ($1).
  isRegex: z.boolean().default(false),
});

const UpdateRedirectSchema = z.object({
  fromPath: z.string().trim().min(1).max(300).optional(),
  toUrl: z.string().trim().max(1000).optional(),
  statusCode: StatusCodeSchema.optional(),
  isRegex: z.boolean().optional(),
});

function handleError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof RedirectError) {
    sendError(res, err.httpStatus, err.code, err.message);
    return;
  }
  next(err);
}

export function redirectsRouter(): Router {
  const router = Router();

  const REDIRECT_FIELDS = ['id', 'fromPath', 'toUrl', 'statusCode', 'hits', 'createdAt'] as const;

  router.get('/', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { fields, error: fieldError } = parseFields(req.query.fields, REDIRECT_FIELDS, 'id');
    const { sort, descending, error: sortError } = parseSort(req.query.sort, REDIRECT_SORT_FIELDS);
    const error = fieldError ?? sortError;
    if (error) {
      sendError(res, 422, 'VALIDATION_ERROR', error.message, [error]);
      return;
    }
    const { db } = getDatabase(getDbPath());
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const total = await countRedirects(db);
    const rows = await listRedirects(db, {
      limit,
      offset: (page - 1) * limit,
      ...(sort ? { sort: sort as (typeof REDIRECT_SORT_FIELDS)[number], descending } : {}),
    });
    setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    sendOk(res, { items: applyFields(rows as Array<Record<string, unknown>>, fields) }, 200, {
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  });

  /** With an If-Match header, the redirect must still be the version the caller read; answers 404/412 and returns null otherwise. */
  async function ifMatchRedirect(req: Request, res: Response) {
    const { db } = getDatabase(getDbPath());
    const current = await getRedirect(db, String(req.params.id));
    const header = req.header('if-match');
    if (header && !current) {
      sendError(res, 404, 'REDIRECT_NOT_FOUND', 'Redirect not found.');
      return null;
    }
    if (header && current && !etagStrongMatches(header, etagOf(current))) {
      sendError(res, 412, 'PRECONDITION_FAILED', 'This redirect changed since you read it. Read it again and retry.');
      return null;
    }
    return current;
  }

  // The most-hit public addresses that answered 404, so the owner can redirect them.
  router.get('/not-found', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>);
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { db } = getDatabase(getDbPath());
    // The log itself keeps the most-hit 500 lines; paging walks that kept list.
    const { items, pagination } = paginate(await listNotFound(db, 500), params);
    setPaginationLinks(req, res, pagination);
    sendOk(res, { items }, 200, { pagination });
  });

  // Dismiss one 404 log line (?path=/old), or the whole log when no path is given.
  router.delete('/not-found', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (path) await clearNotFound(db, path);
    else await clearAllNotFound(db);
    sendOk(res, { deleted: true });
  });

  router.get('/export.csv', requirePermission('settings:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="redirects.csv"');
    res.send(await exportRedirectsCsv(db));
  });

  // Body: { csv, dryRun? }. Dry run (the default) reports every row without writing anything.
  router.post('/import', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ csv: z.string().max(2_000_000), dryRun: z.boolean().default(true) }).safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Send { csv, dryRun }.');
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const report = await importRedirectsCsv(db, parsed.data.csv, parsed.data.dryRun);
      // A handful of new sources: drop only their cached copies. A bulk import is not worth
      // picking through entry by entry, so past 50 the whole cache goes (task 218 step 1).
      if (!parsed.data.dryRun && report.created > 0) {
        // A pattern covers many paths, so any regex rule drops the whole cache.
        if (report.created > 50 || report.createdRegex > 0) publicRouteCache.invalidateAll();
        else publicRouteCache.invalidatePaths(report.createdPaths);
      }
      sendOk(res, report);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.post('/', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = CreateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid redirect.'), parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const created = await createRedirect(db, parsed.data);
      if (created.isRegex) publicRouteCache.invalidateAll();
      else publicRouteCache.invalidatePaths([created.fromPath]);
      sendOk(res, created, 201);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.get('/:id', requirePermission('settings:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const redirect = await getRedirect(db, String(req.params.id));
    if (!redirect) {
      sendError(res, 404, 'REDIRECT_NOT_FOUND', 'Redirect not found.');
      return;
    }
    if (answerNotModified(req, res, redirect)) return;
    sendOk(res, redirect);
  });

  router.patch('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    const parsed = UpdateRedirectSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid redirect update payload.', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const before = await ifMatchRedirect(req, res);
      if (req.header('if-match') && !before) return;
      const updated = await updateRedirect(db, String(req.params.id), parsed.data);
      // Both addresses: the old source may serve a page again, the new one must stop serving its cached copy.
      // A pattern on either side covers many paths, so the whole cache goes.
      if (before?.isRegex || updated.isRegex) publicRouteCache.invalidateAll();
      else publicRouteCache.invalidatePaths([before?.fromPath, updated.fromPath].filter((p): p is string => Boolean(p)));
      sendOk(res, updated);
    } catch (err) {
      handleError(err, res, next);
    }
  });

  router.delete('/:id', requirePermission('settings:manage'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { db } = getDatabase(getDbPath());
      const before = await ifMatchRedirect(req, res);
      if (req.header('if-match') && !before) return;
      await deleteRedirect(db, String(req.params.id));
      if (before && !before.isRegex) publicRouteCache.invalidatePaths([before.fromPath]);
      else publicRouteCache.invalidateAll();
      sendOk(res, { deleted: true });
    } catch (err) {
      handleError(err, res, next);
    }
  });

  return router;
}
