/**
 * @module routes/taxonomies.ts
 * @description WordPress-equivalent Taxonomies & Terms API (Categories & Tags).
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, count, desc, eq, inArray, like, ne, or, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, getDatabase as getConn } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { postTerms, taxonomies, terms } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { sendPagedItems, setPaginationLinks } from '../http/respond.js';
import { applyFields, ListQueryError, paginationMeta, parseListQuery, sendListQueryError } from '../http/list-query.js';
import { answerNotModified, etagOf, ifMatchFailed } from '../http/etag.js';
import { ensureTermsPermission, mergeTerms, wouldCreateTermCycle, ensureTermWpId } from '../services/content/term-service.js';

import { slugifyText } from '../services/slugify.js';
import { normalizeCanonicalOverride, SEO_ROBOTS_VALUES } from '../../shared/seo.js';
import { appendMenuOrder, MENU_ORDER_MAX, MENU_ORDER_MIN, reorderInGroup } from '../services/content/ordering-service.js';
import { getDefaultCategoryId, isDefaultCategory } from '../services/content/default-category.js';

const UpdateTermSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    slug: z.string().trim().regex(/^[a-z0-9-]+$/),
    description: z.string().trim().max(300).nullable(),
    seoTitle: z.string().trim().max(160).optional().nullable(),
    seoDescription: z.string().trim().max(320).optional().nullable(),
    canonicalUrl: z.string().trim().max(500).refine((v) => normalizeCanonicalOverride(v) !== null, 'Enter an http(s) address or a path starting with /.').transform((v) => normalizeCanonicalOverride(v)).optional().nullable(),
    seoRobots: z.enum(SEO_ROBOTS_VALUES).optional().nullable(),
    parentId: z.string().nullable(),
    menuOrder: z.number().int().min(MENU_ORDER_MIN).max(MENU_ORDER_MAX),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change.' });

const MergeTermSchema = z.object({ targetId: z.string().min(1) });
const BulkSetParentSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
  /** New parent term; null = top level. Key required. */
  parentId: z.string().min(1).max(64).nullable(),
});

const BulkDeleteTermsSchema = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
  /** Move every deleted term's posts to this term first; it must not be deleted itself. */
  reassignTo: z.string().min(1).max(64).optional(),
});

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
  seoTitle: z.string().trim().max(160).optional().nullable(),
  seoDescription: z.string().trim().max(320).optional().nullable(),
  canonicalUrl: z.string().trim().max(500).refine((v) => normalizeCanonicalOverride(v) !== null, 'Enter an http(s) address or a path starting with /.').transform((v) => normalizeCanonicalOverride(v)).optional().nullable(),
  seoRobots: z.enum(SEO_ROBOTS_VALUES).optional().nullable(),
  parentId: z.string().optional().nullable(),
  menuOrder: z.number().int().min(MENU_ORDER_MIN).max(MENU_ORDER_MAX).optional(),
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

  router.get('/', async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select().from(taxonomies));
    const counts = await execAll(db.select({ taxonomySlug: terms.taxonomySlug, n: count() }).from(terms).groupBy(terms.taxonomySlug));
    const bySlug = new Map(counts.map((c) => [c.taxonomySlug, Number(c.n)]));
    const items = rows.map((t) => ({ ...t, termCount: bySlug.get(t.slug) ?? 0 }));
    sendPagedItems(req, res, items, { defaultLimit: 500 });
  });

  router.get('/:taxonomy/terms', async (req: Request, res: Response) => {
    const taxSlug = String(req.params.taxonomy);
    const { db } = getDatabase(getDbPath());
    const tax = await execGet(db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.slug, taxSlug)));
    if (!tax) return fail(res, 404, 'TAXONOMY_NOT_FOUND', `Taxonomy '${taxSlug}' not found.`);
    let q;
    try {
      q = parseListQuery(req.query as Record<string, unknown>, {
        sorts: ['name', 'slug', 'createdAt', 'newest', 'oldest', 'menuOrder'],
        defaultSort: 'menuOrder', defaultLimit: 100, maxLimit: 500,
        fields: ['id', 'taxonomySlug', 'name', 'slug', 'description', 'parentId', 'menuOrder', 'createdAt', 'postCount'],
      });
      // newest/oldest already name a direction; an order= or +/- on them is a 422 instead of
      // silently answering newest first. Read without req.query.<name> so OpenAPI is unchanged.
      const directed = Object.hasOwn(req.query, 'order') || (typeof req.query.sort === 'string' && /^[+-]/.test(req.query.sort));
      if ((q.sort === 'newest' || q.sort === 'oldest') && directed) {
        throw new ListQueryError([{ path: 'sort', code: 'unknown_order', message: 'sort=newest and sort=oldest set their own direction; order and +/- are not used with them.' }]);
      }
    } catch (err) { if (sendListQueryError(res, err)) return; throw err; }
    const { page, limit } = q;
    const sort = q.sort;
    // ?search= matches name, slug or description; % and _ in the text are literal, not wildcards.
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const like = `%${search.replace(/[!%_]/g, '!$&').toLowerCase()}%`;
    const filter = search
      ? and(eq(terms.taxonomySlug, taxSlug), or(
          sql`lower(${terms.name}) LIKE ${like} ESCAPE '!'`,
          sql`lower(${terms.slug}) LIKE ${like} ESCAPE '!'`,
          sql`lower(coalesce(${terms.description}, '')) LIKE ${like} ESCAPE '!'`,
        ))
      : eq(terms.taxonomySlug, taxSlug);
    const totalRow = await execGet(db.select({ n: count() }).from(terms).where(filter));
    const total = Number(totalRow?.n ?? 0);
    const orderCol = sort === 'slug' ? terms.slug : sort === 'menuOrder' ? terms.menuOrder : sort === 'createdAt' || sort === 'newest' || sort === 'oldest' ? terms.createdAt : terms.name;
    const order = sort === 'newest' || (sort !== 'oldest' && q.order === 'desc') ? desc(orderCol) : asc(orderCol);
    const rows = await execAll(db
      .select()
      .from(terms)
      .where(filter)
      .orderBy(order, asc(terms.menuOrder), asc(terms.name))
      .limit(limit)
      .offset((page - 1) * limit));
    // ?includeCount=true adds postCount: how many posts carry each term.
    let items: Array<Record<string, unknown>> = rows as Array<Record<string, unknown>>;
    if (req.query.includeCount === 'true' && rows.length > 0) {
      const counts = await execAll(db
        .select({ termId: postTerms.termId, n: count() })
        .from(postTerms)
        .where(sql`${postTerms.termId} IN (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)})`)
        .groupBy(postTerms.termId));
      const byId = new Map(counts.map((c) => [c.termId, Number(c.n)]));
      items = rows.map((r) => ({ ...r, postCount: byId.get(r.id) ?? 0 }));
    } else if (req.query.includeCount === 'true') {
      items = [];
    }

    setPaginationLinks(req, res, { page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    res.status(200).json({
      success: true,
      data: { items: applyFields(items as unknown as Array<Record<string, unknown>>, q.fields) },
      meta: {
        timestamp: new Date().toISOString(),
        version: API_VERSION,
        pagination: paginationMeta(total, q),
      },
    });
  });

  // Prune unused: terms of this taxonomy attached to no post. Preview by
  // default; { apply: true } deletes them (children move up one level, like
  // single delete) and fires delete_term per term.
  router.post('/:taxonomy/terms/prune-unused', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const taxSlug = String(req.params.taxonomy);
    const { db } = getDatabase(getDbPath());
    const tax = await execGet(db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.slug, taxSlug)));
    if (!tax) return fail(res, 404, 'TAXONOMY_NOT_FOUND', `Taxonomy '${taxSlug}' not found.`);
    const apply = (req.body as { apply?: unknown } | undefined)?.apply === true;
    const all = await execAll(db.select().from(terms).where(eq(terms.taxonomySlug, taxSlug)).orderBy(asc(terms.name)));
    const usedRows = await execAll(db.select({ termId: postTerms.termId }).from(postTerms));
    const used = new Set(usedRows.map((r) => r.termId));
    // The default category is never pruned, even while no post carries it yet:
    // single delete and merge already refuse it, so prune must not offer it.
    const defaultCategoryId = taxSlug === 'category' ? await getDefaultCategoryId(db) : null;
    const unused = all.filter((t) => !used.has(t.id) && t.id !== defaultCategoryId);
    if (!apply) {
      res.status(200).json({
        success: true,
        data: { applied: false, terms: unused.map((t) => ({ id: t.id, name: t.name, slug: t.slug })) },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Deepest first is unnecessary: reparenting to the deleted term's parent
    // works in any order, and a pruned child of a pruned parent ends at the
    // nearest surviving ancestor because its parent pointer is rewritten when
    // the parent goes (children are matched by current parentId each time).
    for (const term of unused) {
      const current = await execGet(db.select().from(terms).where(eq(terms.id, term.id)));
      if (!current) continue;
      await execRun(db.update(terms).set({ parentId: current.parentId }).where(eq(terms.parentId, term.id)));
      await execRun(db.delete(terms).where(eq(terms.id, term.id)));
      fireHook('delete_term', { termId: term.id, taxonomy: taxSlug, slug: term.slug });
    }
    if (unused.length > 0) publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { applied: true, deleted: unused.length, terms: unused.map((t) => ({ id: t.id, name: t.name, slug: t.slug })) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // Bulk delete: registered before POST /:taxonomy/terms, which would otherwise
  // read "terms" as a taxonomy and "bulk-delete" as its term list.
  router.post('/terms/bulk-delete', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const parsed = BulkDeleteTermsSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'ids is required.');
    const ids = [...new Set(parsed.data.ids)];
    const { db } = getDatabase(getDbPath());
    let target: { id: string; taxonomySlug: string } | null = null;
    if (parsed.data.reassignTo) {
      if (ids.includes(parsed.data.reassignTo)) {
        return fail(res, 422, 'REASSIGN_INVALID', 'reassignTo cannot be one of the terms being deleted.');
      }
      target = (await execGet(db.select({ id: terms.id, taxonomySlug: terms.taxonomySlug }).from(terms).where(eq(terms.id, parsed.data.reassignTo)))) ?? null;
      if (!target) return fail(res, 422, 'REASSIGN_INVALID', 'reassignTo term not found.');
    }
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const termId of ids) {
      const gone = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
      if (!gone) { results.push({ id: termId, ok: false, error: 'Term not found.' }); continue; }
      if (await isDefaultCategory(db, gone)) {
        results.push({ id: termId, ok: false, error: 'This is the default post category. Pick another default in Settings → Reading first.' });
        continue;
      }
      if (target && target.taxonomySlug !== gone.taxonomySlug) {
        results.push({ id: termId, ok: false, error: 'reassignTo is in a different taxonomy.' });
        continue;
      }
      if (target) {
        await mergeTerms(getConn(getDbPath()), gone.id, target.id);
      } else {
        // Children move up one level, like the single delete.
        await execRun(db.update(terms).set({ parentId: gone.parentId }).where(eq(terms.parentId, termId)));
        await execRun(db.delete(terms).where(eq(terms.id, termId)));
      }
      fireHook('delete_term', { termId, taxonomy: gone.taxonomySlug, slug: gone.slug });
      results.push({ id: termId, ok: true });
    }
    publicRouteCache.invalidateAll();
    const deleted = results.filter((r) => r.ok).length;
    res.status(200).json({
      success: true,
      data: { deleted, failed: ids.length - deleted, results },
    });
  });

  // Bulk re-parent: move selected terms under one parent (or to the top level with null).
  // Registered before POST /:taxonomy/terms so it is never read as a taxonomy named "terms".
  router.post('/terms/bulk-set-parent', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const parsed = BulkSetParentSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'VALIDATION_ERROR', 'ids and parentId are required (parentId null = top level).');
    const { db } = getDatabase(getDbPath());
    const parentId = parsed.data.parentId;
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    let parent: { id: string; taxonomySlug: string } | undefined;
    if (parentId) {
      parent = await execGet(db.select({ id: terms.id, taxonomySlug: terms.taxonomySlug }).from(terms).where(eq(terms.id, parentId)));
      if (!parent) return fail(res, 400, 'PARENT_INVALID', 'Parent term not found.');
    }
    for (const id of [...new Set(parsed.data.ids)]) {
      const term = await execGet(db.select().from(terms).where(eq(terms.id, id)));
      if (!term) { results.push({ id, ok: false, error: 'Term not found.' }); continue; }
      if (parent) {
        if (term.taxonomySlug !== parent.taxonomySlug) { results.push({ id, ok: false, error: 'Parent is in a different taxonomy.' }); continue; }
        const tax = await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, term.taxonomySlug)));
        if (!tax?.hierarchical) { results.push({ id, ok: false, error: 'This taxonomy has no parent terms.' }); continue; }
        if (await wouldCreateTermCycle(getConn(getDbPath()), id, parentId!)) { results.push({ id, ok: false, error: 'A term cannot be its own ancestor.' }); continue; }
      }
      await execRun(db.update(terms).set({ parentId }).where(eq(terms.id, id)));
      results.push({ id, ok: true });
    }
    if (results.some((r) => r.ok)) publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { updated: results.filter((r) => r.ok).length, results },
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
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid term input.'), httpStatus: 400 },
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

    const parentId = tax.hierarchical ? parsed.data.parentId ?? null : null;
    let menuOrder = parsed.data.menuOrder;
    if (menuOrder === undefined) {
      const top = await execGet(db.select({ top: sql<number>`max(${terms.menuOrder})` }).from(terms)
        .where(and(eq(terms.taxonomySlug, taxSlug), parentId ? eq(terms.parentId, parentId) : isNull(terms.parentId))));
      menuOrder = appendMenuOrder(top?.top === null || top?.top === undefined ? null : Number(top.top));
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
        seoTitle: parsed.data.seoTitle ?? null,
        seoDescription: parsed.data.seoDescription ?? null,
        canonicalUrl: parsed.data.canonicalUrl ?? null,
        seoRobots: parsed.data.seoRobots ?? null,
        parentId,
        menuOrder,
        createdAt: nowIso,
      }));

    await ensureTermWpId(getConn(getDbPath()), id);
    publicRouteCache.invalidateAll();
    const term = await execGet(db.select().from(terms).where(eq(terms.id, id)));
    fireHook('created_term', { termId: id, taxonomy: taxSlug, slug, name: parsed.data.name, parentId: term?.parentId ?? null });
    res.status(201).json({
      success: true,
      data: { term },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /** GET /api/v1/taxonomies/terms/:termId — one term, ETag/304 (task 141). */
  router.get('/terms/:termId', async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const term = await execGet(db.select().from(terms).where(eq(terms.id, String(req.params.termId))));
    if (!term) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    if (answerNotModified(req, res, term)) return;
    res.status(200).json({ success: true, data: { term }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  // Manual (drag) order inside one parent group: renumber 10, 20, 30, ...
  router.post('/:taxonomy/terms/reorder', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const taxSlug = String(req.params.taxonomy);
    const parsed = z.object({
      ids: z.array(z.string().min(1).max(64)).min(1).max(500),
      parentId: z.string().min(1).max(64).nullable().optional(),
    }).safeParse(req.body);
    if (!parsed.success || new Set(parsed.data.ids).size !== parsed.data.ids.length) {
      return fail(res, 400, 'VALIDATION_ERROR', 'Send ids once each, between 1 and 500 of them.');
    }
    const { db } = getDatabase(getDbPath());
    const tax = await execGet(db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.slug, taxSlug)));
    if (!tax) return fail(res, 404, 'TAXONOMY_NOT_FOUND', `Taxonomy '${taxSlug}' not found.`);
    const result = await reorderInGroup(getConn(getDbPath()), {
      table: 'terms', scopeColumn: 'taxonomy_slug', scopeValue: taxSlug,
      parentId: parsed.data.parentId ?? null,
    }, parsed.data.ids);
    if (!result.ok) return fail(res, 422, result.code, result.message);
    publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { items: result.items }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.patch('/terms/:termId', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const { db } = getDatabase(getDbPath());
    const term = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    if (!term) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    if (ifMatchFailed(req, term)) {
      res.set('ETag', etagOf(term));
      return fail(res, 412, 'PRECONDITION_FAILED', 'This term changed since you loaded it. Reload and try again.');
    }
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

  // Duplicate: same taxonomy/parent/description, fresh slug, no post assignments copied.
  router.post('/terms/:termId/duplicate', requirePermission('terms:manage'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const { db } = getDatabase(getDbPath());
    const src = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    if (!src) return fail(res, 404, 'TERM_NOT_FOUND', 'Term not found.');
    let slug = `${src.slug}-copy`;
    for (let n = 2; await execGet(db.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, src.taxonomySlug), eq(terms.slug, slug)))); n += 1) {
      slug = `${src.slug}-copy-${n}`;
    }
    const id = randomUUID();
    const name = `${src.name} (Copy)`.slice(0, 100);
    await execRun(db.insert(terms).values({
      id, taxonomySlug: src.taxonomySlug, name, slug,
      description: src.description, parentId: src.parentId, createdAt: new Date().toISOString(),
    }));
    publicRouteCache.invalidateAll();
    const term = await execGet(db.select().from(terms).where(eq(terms.id, id)));
    fireHook('created_term', { termId: id, taxonomy: src.taxonomySlug, slug, name, parentId: src.parentId });
    res.status(201).json({ success: true, data: { term }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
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
    if (await isDefaultCategory(db, source)) return fail(res, 409, 'DEFAULT_CATEGORY', 'This is the default post category. Pick another default in Settings → Reading first.');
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
    if (await isDefaultCategory(db, gone)) return fail(res, 409, 'DEFAULT_CATEGORY', 'This is the default post category. Pick another default in Settings → Reading first.');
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
