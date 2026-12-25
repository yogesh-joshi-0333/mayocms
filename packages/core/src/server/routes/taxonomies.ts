/**
 * @module routes/taxonomies.ts
 * @description WordPress-equivalent Taxonomies & Terms API (Categories & Tags).
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { taxonomies, terms } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';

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
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `term-${Date.now()}`
  );
}

export function taxonomiesRouter(): Router {
  const router = Router();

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
    const items = await execAll(db
      .select()
      .from(terms)
      .where(eq(terms.taxonomySlug, taxSlug))
      .orderBy(asc(terms.name)));

    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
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

  router.delete('/terms/:termId', requirePermission('posts:delete'), async (req: Request, res: Response) => {
    const termId = String(req.params.termId);
    const { db } = getDatabase(getDbPath());
    const gone = await execGet(db.select().from(terms).where(eq(terms.id, termId)));
    await execRun(db.delete(terms).where(eq(terms.id, termId)));
    if (gone) fireHook('delete_term', { termId, taxonomy: gone.taxonomySlug, slug: gone.slug });
    publicRouteCache.invalidateAll();
    res.status(200).json({
      success: true,
      data: { deletedId: termId },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
