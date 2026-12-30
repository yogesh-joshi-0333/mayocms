/**
 * @module routes/taxonomies.ts
 * @description WordPress-equivalent Taxonomies & Terms API (Categories & Tags).
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, count, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { taxonomies, terms } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { setPaginationLinks } from '../http/respond.js';
import { ensureTermsPermission, mergeTerms, wouldCreateTermCycle } from '../services/content/term-service.js';
import { getDatabase as getConn } from '../db/client.js';
import { slugifyText } from '../services/slugify.js';

const UpdateTermSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: z.string().trim().regex(/^[a-z0-9-]+$/),
    description: z.string().trim().max(300).nullable(),
    parentId: z.string().nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change.' });

const MergeTermSchema = z.object({ targetId: z.string().min(1) });

function fail(res: Response, httpStatus: number, code: string, message: string): void {
  res.status(httpStatus).json({
    success: false,
    error: { code, message, httpStatus },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

const CreateTermSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  description: z.string().trim().max(300).optional(),
  parentId: z.string().optional().nullable(),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function slugify(name: string): string {
  return (
    slugifyText(name, 200) || `term-${Date.now()}`
  );
}

export function taxonomiesRouter(): Router {
  const router = Router();
  // Sites installed before terms:manage existed get the permission on the first term change.
  router.use((req, _res, next) => {
    if (req.method === 'GET') return next();
    ensureTermsPermission(getConn(getDbPath())).then(() => next(), next);
  });

  router.get('/', async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = await execAll(db.select().from(taxonomies));
    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/:taxonomy/terms', async (req: Request, res: Response) => {
    const taxSlug = String(req.params.taxonomy);
    const { db } = getDatabase(getDbPath());
    const tax = await execGet(db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.slug, taxSlug)));
    if (!tax) return fail(res, 404, 'TAXONOMY_NOT_FOUND', `Taxonomy '${taxSlug}' not found.`);
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(500, Math.max(1, Number.parseInt(String(req.query.limit ?? '100'), 10) || 100));
    const totalRow = await execGet(db.select({ n: count() }).from(terms).where(eq(terms.taxonomySlug, taxSlug)));
    const total = Number(totalRow?.n ?? 0);
    const items = await execAll(db
      .select()
      .from(terms)
      .where(eq(terms.taxonomySlug, taxSlug))
      .orderBy(asc(terms.name))
      .limit(limit)
      .offset((page - 1) * limit));

    setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    res.status(200).json({
      success: true,
      data: { items },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  });

  router.post('/:taxonomy/terms', requirePermission('posts:create'), async (req: Request, res: Response) => {
    const taxSlug = String(req.params.taxonomy);
    const { db } = getDatabase(getDbPath());

    const tax = await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, taxSlug)));
    if (!tax) {
      res.status(404).json({
        success: false,
        error: { code: 'TAXONOMY_NOT_FOUND', message: `Taxonomy '${taxSlug}' not found.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = CreateTermSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid term input.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (parsed.data.parentId) {
      if (!tax.hierarchical) return fail(res, 422, 'NOT_HIERARCHICAL', 'This taxonomy has no parent terms.');
      const parent = await execGet(db.select().from(terms).where(eq(terms.id, parsed.data.parentId)));
      if (!parent || parent.taxonomySlug !== taxSlug) return fail(res, 422, 'PARENT_INVALID', 'Parent term not found in this taxonomy.');
    }

    const slug = parsed.data.slug || slugify(parsed.data.name);
    const dup = await execGet(db
      .select({ id: terms.id })
      .from(terms)
      .where(and(eq(terms.taxonomySlug, taxSlug), eq(terms.slug, slug))));

    if (dup) {
      res.status(409).json({
        success: false,
        error: { code: 'TERM_EXISTS', message: `Term '${slug}' already exists.`, httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const id = randomUUID();
    const nowIso = new Date().toISOString();
    await execRun(db.insert(terms)
      .values({
        id,
        taxonomySlug: taxSlug,
        name: parsed.data.name,
        slug,
        description: parsed.data.description ?? null,
        parentId: tax.hierarchical ? parsed.data.parentId ?? null : null,
        createdAt: nowIso,
      }));

    publicRouteCache.invalidateAll();
    const term = await execGet(db.select().from(terms).where(eq(terms.id, id)));
    fireHook('created_term', { termId: id, taxonomy: taxSlug, slug, name: parsed.data.name, parentId: term?.parentId ?? null });
    res.status(201).json({
      success: true,
      data: { term },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.patch('/terms/:termId', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const { db } = getDatabase(getDbPath());
    const term = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    if (!term) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    const parsed = UpdateTermSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'Invalid term input.');
    const patch = parsed.data;
    if (patch.slug !== undefined && patch.slug !== term.slug) {
      const dup = await execGet(db
        .select({ id: terms.id })
        .from(terms)
        .where(and(eq(terms.taxonomySlug, term.taxonomySlug), eq(terms.slug, patch.slug), ne(terms.id, termId))));
      if (dup) return fail(res, 409, 'TERM_EXISTS', `Term '${patch.slug}' already exists.`);
    }
    if (patch.parentId !== undefined && patch.parentId !== null) {
      const tax = await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, term.taxonomySlug)));
      if (!tax?.hierarchical) return fail(res, 422, 'NOT_HIERARCHICAL', 'This taxonomy has no parent terms.');
      const parent = await execGet(db.select().from(terms).where(eq(terms.id, patch.parentId)));
      if (!parent || parent.taxonomySlug !== term.taxonomySlug) return fail(res, 422, 'PARENT_INVALID', 'Parent term not found in this taxonomy.');
      if (await wouldCreateTermCycle(getConn(getDbPath()), termId, patch.parentId)) {
        return fail(res, 422, 'PARENT_CYCLE', 'A term cannot be its own ancestor.');
      }
    }
    await execRun(db.update(terms).set(patch).where(eq(terms.id, termId)));
    publicRouteCache.invalidateAll();
    const updated = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    res.status(200).json({ success: true, data: { term: updated }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  // Merge: every post tagged with the source gets the target once, then the source goes away.
  router.post('/terms/:termId/merge', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const parsed = MergeTermSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'targetId is required.');
    const { db } = getDatabase(getDbPath());
    const source = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    const target = await execGet(db.select().from(terms).where(eq(terms.id, parsed.data.targetId)));
    if (!source || !target) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    if (source.id === target.id) return fail(res, 422, 'MERGE_SAME', 'Pick a different term to merge into.');
    if (source.taxonomySlug !== target.taxonomySlug) return fail(res, 422, 'TAXONOMY_MISMATCH', 'Terms must be in the same taxonomy.');
    await mergeTerms(getConn(getDbPath()), source.id, target.id);
    fireHook('delete_term', { termId, taxonomy: source.taxonomySlug, slug: source.slug });
    publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { mergedInto: target.id }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  // Deleting a term keeps its children (they move up one level). ?reassignTo=<id> moves its posts to another term first.
  router.delete('/terms/:termId', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const { db } = getDatabase(getDbPath());
    const gone = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    if (!gone) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    const reassignTo = typeof req.query.reassignTo === 'string' ? req.query.reassignTo : '';
    if (reassignTo) {
      const target = await execGet(db.select().from(terms).where(eq(terms.id, reassignTo)));
      if (!target || target.taxonomySlug !== gone.taxonomySlug || target.id === gone.id) {
        return fail(res, 422, 'REASSIGN_INVALID', 'reassignTo must be another term of the same taxonomy.');
      }
      await mergeTerms(getConn(getDbPath()), gone.id, target.id);
    } else {
      await execRun(db.update(terms).set({ parentId: gone.parentId }).where(eq(terms.parentId, termId)));
      await execRun(db.delete(terms).where(eq(terms.id, termId)));
    }
    fireHook('delete_term', { termId, taxonomy: gone.taxonomySlug, slug: gone.slug });
    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { deletedId: termId },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
