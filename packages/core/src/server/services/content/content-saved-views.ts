/**
 * @module services/content/content-saved-views.ts
 * @description Saved content-list views (task 56): a named set of list filters
 * one user keeps for one post type ("My drafts", "Sticky pages"). Stored as
 * one private settings row per user (no new table), like editor patterns.
 * A view holds only the filter keys the content list itself accepts, with
 * values the list would accept, so applying a view can never smuggle a
 * query the list route would refuse. Views are personal: another user's
 * view is invisible, not merely read-only.
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';

export const MAX_SAVED_VIEWS_PER_USER = 50;

/** A refusal the admin may see as-is; anything else is a server fault, not a message for the client. */
export class SavedViewValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SavedViewValidationError';
  }
}

export interface ContentSavedView {
  id: string;
  name: string;
  postType: string;
  query: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

/** Filter keys of GET /api/v1/content/:postType a view may carry. */
const QUERY_RULES: Record<string, (value: string) => boolean> = {
  status: (v) => ['all', 'draft', 'pending', 'published', 'private', 'scheduled', 'archived', 'trash'].includes(v),
  sort: (v) => ['createdAt', 'updatedAt', 'publishedAt', 'title', 'menuOrder'].includes(v.replace(/^[+-]/, '')),
  order: (v) => v === 'asc' || v === 'desc',
  sticky: (v) => ['1', '0', 'true', 'false'].includes(v),
  visibility: (v) => ['public', 'members', 'password'].includes(v),
  locale: (v) => /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(v),
  limit: (v) => /^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 100,
  from: (v) => Number.isFinite(Date.parse(v)),
  to: (v) => Number.isFinite(Date.parse(v)),
  search: () => true,
  authorId: () => true,
  termId: () => true,
  parentId: () => true,
};

/** Checks a create/patch request; throws with a plain message the admin can show. */
export function validateSavedViewInput(input: { name?: unknown; postType?: unknown; query?: unknown }): {
  name: string;
  postType: string;
  query: Record<string, string>;
} {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) throw new SavedViewValidationError('Give the view a name of at most 80 characters.');
  const postType = typeof input?.postType === 'string' ? input.postType.trim() : '';
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(postType)) throw new SavedViewValidationError('Choose which post type this view is for.');
  if (typeof input.query !== 'object' || input.query === null || Array.isArray(input.query)) {
    throw new SavedViewValidationError('A view needs its list filters, like { "status": "draft" }.');
  }
  const query: Record<string, string> = {};
  for (const [key, raw] of Object.entries(input.query as Record<string, unknown>)) {
    const rule = QUERY_RULES[key];
    if (!rule) throw new SavedViewValidationError(`"${key}" is not a content-list filter a view can save.`);
    const value = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : '';
    if (!value || value.length > 200 || !rule(value)) {
      throw new SavedViewValidationError(`The "${key}" filter value is not one the content list accepts.`);
    }
    query[key] = value;
  }
  if (Object.keys(query).length === 0) throw new SavedViewValidationError('A view needs at least one list filter.');
  // The list route refuses a backwards range, so a view must not save one.
  const toMs = query.to ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(query.to) ? `${query.to}T23:59:59.999Z` : query.to) : NaN;
  if (query.from && query.to && Date.parse(query.from) > toMs) {
    throw new SavedViewValidationError('The "from" date must not be after the "to" date.');
  }
  return { name, postType, query };
}

const keyFor = (userId: string) => `content_saved_views:${userId}`;

async function readViews(db: MayoDB, userId: string): Promise<ContentSavedView[]> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, keyFor(userId))));
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (v): v is ContentSavedView =>
        typeof v === 'object' && v !== null &&
        typeof (v as ContentSavedView).id === 'string' &&
        typeof (v as ContentSavedView).name === 'string' &&
        typeof (v as ContentSavedView).postType === 'string' &&
        typeof (v as ContentSavedView).query === 'object' && (v as ContentSavedView).query !== null,
    );
  } catch {
    return [];
  }
}

async function writeViews(db: MayoDB, userId: string, views: ContentSavedView[]): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const value = JSON.stringify(views);
  const updatedAt = new Date().toISOString();
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: keyFor(userId), value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } }),
  );
}

function assertNameFree(views: ContentSavedView[], name: string, postType: string, exceptId?: string): void {
  if (views.some((v) => v.id !== exceptId && v.postType === postType && v.name.toLowerCase() === name.toLowerCase())) {
    throw new SavedViewValidationError(`A view named "${name}" already exists for this post type.`);
  }
}

export async function listSavedViews(db: MayoDB, userId: string, postType?: string): Promise<ContentSavedView[]> {
  const views = await readViews(db, userId);
  return postType ? views.filter((v) => v.postType === postType) : views;
}

export async function createSavedView(
  db: MayoDB,
  userId: string,
  input: { name?: unknown; postType?: unknown; query?: unknown },
): Promise<ContentSavedView> {
  const { name, postType, query } = validateSavedViewInput(input);
  const views = await readViews(db, userId);
  if (views.length >= MAX_SAVED_VIEWS_PER_USER) {
    throw new SavedViewValidationError(`At most ${MAX_SAVED_VIEWS_PER_USER} views can be saved. Delete one first.`);
  }
  assertNameFree(views, name, postType);
  const now = new Date().toISOString();
  const view: ContentSavedView = { id: randomUUID(), name, postType, query, createdAt: now, updatedAt: now };
  await writeViews(db, userId, [...views, view]);
  return view;
}

/** Null when the user has no such view (another user's view counts as none). */
export async function updateSavedView(
  db: MayoDB,
  userId: string,
  id: string,
  input: { name?: unknown; postType?: unknown; query?: unknown },
): Promise<ContentSavedView | null> {
  const views = await readViews(db, userId);
  const current = views.find((v) => v.id === id);
  if (!current) return null;
  const { name, postType, query } = validateSavedViewInput({
    name: input?.name === undefined ? current.name : input.name,
    postType: input?.postType === undefined ? current.postType : input.postType,
    query: input?.query === undefined ? current.query : input.query,
  });
  assertNameFree(views, name, postType, id);
  const updated: ContentSavedView = { ...current, name, postType, query, updatedAt: new Date().toISOString() };
  await writeViews(db, userId, views.map((v) => (v.id === id ? updated : v)));
  return updated;
}

export async function deleteSavedView(db: MayoDB, userId: string, id: string): Promise<boolean> {
  const views = await readViews(db, userId);
  const kept = views.filter((v) => v.id !== id);
  if (kept.length === views.length) return false;
  await writeViews(db, userId, kept);
  return true;
}
