/**
 * @module services/db/site-clone.ts
 * @description Clone/import address rewrite (task 165): after a bundle or database
 * backup is restored under a new address, replace the old site origin with the new
 * one in settings, post content, menus, redirects and media variant data, so no
 * old-origin address remains. Only whole-origin matches are replaced (the origin
 * followed by `/`, `?`, `#` or the end of the text), so an unrelated site whose
 * address merely starts with the old origin is untouched. JSON columns are parsed
 * and walked string by string, never regex-replaced raw, so escaped slashes and
 * structure survive. A dry run reports the same counts and writes nothing.
 */

import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execRun, execTransaction } from '../../db/async-adapter.js';
import { mediaAssets, menus, posts, redirects, siteSettings, terms, users } from '../../db/schema.js';
import { BackupError } from './backup-service.js';

export interface OriginRewriteReport {
  oldOrigin: string;
  newOrigin: string;
  dryRun: boolean;
  /** Rows changed (or that would change) per table. */
  tables: Record<string, number>;
  totalRows: number;
}

function parseOrigin(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new BackupError('INVALID_ORIGIN', `${label} is not a valid address: ${value}`, 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BackupError('INVALID_ORIGIN', `${label} must start with http:// or https://`, 400);
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new BackupError('INVALID_ORIGIN', `${label} must be only the site origin, like https://example.com (no path)`, 400);
  }
  return url.origin;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces whole-origin occurrences in one string; returns [newText, replacements]. */
export function rewriteOriginInText(text: string, oldOrigin: string, newOrigin: string): [string, number] {
  let count = 0;
  const re = new RegExp(`${escapeRegExp(oldOrigin)}(?=$|[/\\s"'<>?#)}\\]])`, 'g');
  const out = text.replace(re, () => {
    count += 1;
    return newOrigin;
  });
  return [out, count];
}

function rewriteValue(value: unknown, oldOrigin: string, newOrigin: string): [unknown, number] {
  if (typeof value === 'string') return rewriteOriginInText(value, oldOrigin, newOrigin);
  if (Array.isArray(value)) {
    let count = 0;
    const out = value.map((item) => {
      const [next, n] = rewriteValue(item, oldOrigin, newOrigin);
      count += n;
      return next;
    });
    return [out, count];
  }
  if (value && typeof value === 'object') {
    let count = 0;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const [next, n] = rewriteValue(item, oldOrigin, newOrigin);
      count += n;
      out[key] = next;
    }
    return [out, count];
  }
  return [value, 0];
}

/** Rewrites one stored field: JSON is walked, plain text is matched whole-origin. */
export function rewriteOriginInField(text: string | null, oldOrigin: string, newOrigin: string): [string | null, number] {
  if (!text || !text.includes(oldOrigin)) return [text, 0];
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      const [next, count] = rewriteValue(parsed, oldOrigin, newOrigin);
      return count ? [JSON.stringify(next), count] : [text, 0];
    }
  } catch {
    // not JSON: plain text below
  }
  const [out, count] = rewriteOriginInText(text, oldOrigin, newOrigin);
  return [out, count];
}

interface TableSpec {
  name: string;
  load: (db: MayoDB) => Promise<Array<{ id: string; fields: Record<string, string | null> }>>;
  save: (db: MayoDB, id: string, fields: Record<string, string | null>) => Promise<void>;
}

const TABLES: TableSpec[] = [
  {
    name: 'site_settings',
    load: async (db) => (await execAll(db.select().from(siteSettings))).map((r) => ({ id: r.key, fields: { value: r.value } })),
    save: async (db, id, fields) => {
      await execRun(db.update(siteSettings).set({ value: fields.value ?? '' }).where(eq(siteSettings.key, id)));
    },
  },
  {
    name: 'posts',
    load: async (db) =>
      (await execAll(db.select({ id: posts.id, contentBlocks: posts.contentBlocks, excerpt: posts.excerpt, ogImage: posts.ogImage, seoDescription: posts.seoDescription, canonicalUrl: posts.canonicalUrl }).from(posts)))
        .map((r) => ({ id: r.id, fields: { contentBlocks: r.contentBlocks, excerpt: r.excerpt, ogImage: r.ogImage, seoDescription: r.seoDescription, canonicalUrl: r.canonicalUrl } })),
    save: async (db, id, fields) => {
      await execRun(db.update(posts).set({
        contentBlocks: fields.contentBlocks ?? '[]', excerpt: fields.excerpt, ogImage: fields.ogImage, seoDescription: fields.seoDescription, canonicalUrl: fields.canonicalUrl,
      }).where(eq(posts.id, id)));
    },
  },
  {
    name: 'menus',
    load: async (db) => (await execAll(db.select({ id: menus.id, itemsJson: menus.itemsJson }).from(menus))).map((r) => ({ id: r.id, fields: { itemsJson: r.itemsJson } })),
    save: async (db, id, fields) => {
      await execRun(db.update(menus).set({ itemsJson: fields.itemsJson ?? '[]' }).where(eq(menus.id, id)));
    },
  },
  {
    name: 'redirects',
    load: async (db) => (await execAll(db.select({ id: redirects.id, toUrl: redirects.toUrl }).from(redirects))).map((r) => ({ id: r.id, fields: { toUrl: r.toUrl } })),
    save: async (db, id, fields) => {
      await execRun(db.update(redirects).set({ toUrl: fields.toUrl ?? '/' }).where(eq(redirects.id, id)));
    },
  },
  {
    name: 'media_assets',
    load: async (db) => (await execAll(db.select({ id: mediaAssets.id, variantsJson: mediaAssets.variantsJson }).from(mediaAssets))).map((r) => ({ id: r.id, fields: { variantsJson: r.variantsJson } })),
    save: async (db, id, fields) => {
      await execRun(db.update(mediaAssets).set({ variantsJson: fields.variantsJson }).where(eq(mediaAssets.id, id)));
    },
  },
  {
    name: 'terms',
    load: async (db) =>
      (await execAll(db.select({ id: terms.id, description: terms.description, seoDescription: terms.seoDescription, canonicalUrl: terms.canonicalUrl }).from(terms)))
        .map((r) => ({ id: r.id, fields: { description: r.description, seoDescription: r.seoDescription, canonicalUrl: r.canonicalUrl } })),
    save: async (db, id, fields) => {
      await execRun(db.update(terms).set({
        description: fields.description, seoDescription: fields.seoDescription, canonicalUrl: fields.canonicalUrl,
      }).where(eq(terms.id, id)));
    },
  },
  {
    name: 'users',
    load: async (db) => (await execAll(db.select({ id: users.id, avatarUrl: users.avatarUrl }).from(users))).map((r) => ({ id: r.id, fields: { avatarUrl: r.avatarUrl } })),
    save: async (db, id, fields) => {
      await execRun(db.update(users).set({ avatarUrl: fields.avatarUrl }).where(eq(users.id, id)));
    },
  },
];

/**
 * Replaces `oldOrigin` with `newOrigin` across the site's stored addresses.
 * Run it after restoring a backup/clone under a new address (and set SITE_URL in
 * the environment to the new address too; that lives outside the database).
 */
export async function rewriteSiteOrigin(
  db: MayoDB,
  oldOriginInput: string,
  newOriginInput: string,
  options: { dryRun?: boolean } = {},
): Promise<OriginRewriteReport> {
  const oldOrigin = parseOrigin(oldOriginInput, 'The old address');
  const newOrigin = parseOrigin(newOriginInput, 'The new address');
  if (oldOrigin === newOrigin) {
    throw new BackupError('INVALID_ORIGIN', 'The old and new addresses are the same; nothing to rewrite.', 400);
  }
  const tables: Record<string, number> = {};
  const writes: Array<{ spec: TableSpec; id: string; fields: Record<string, string | null> }> = [];
  for (const spec of TABLES) {
    let changed = 0;
    for (const row of await spec.load(db)) {
      const fields: Record<string, string | null> = {};
      let rowCount = 0;
      for (const [field, value] of Object.entries(row.fields)) {
        const [next, n] = rewriteOriginInField(value, oldOrigin, newOrigin);
        fields[field] = next;
        rowCount += n;
      }
      if (rowCount > 0) {
        changed += 1;
        writes.push({ spec, id: row.id, fields });
      }
    }
    tables[spec.name] = changed;
  }
  if (!options.dryRun && writes.length) {
    await execTransaction(db, async (tx) => {
      for (const write of writes) await write.spec.save(tx as MayoDB, write.id, write.fields);
    });
  }
  return {
    oldOrigin, newOrigin, dryRun: Boolean(options.dryRun), tables,
    totalRows: Object.values(tables).reduce((a, b) => a + b, 0),
  };
}
