/**
 * @module services/media/media-usage.ts
 * @description Finds where a media asset is still used (posts incl. excerpts, earlier versions
 * and comments, featured images, SEO images, custom fields, settings, menus, avatars, term
 * descriptions) so deleting it cannot silently break content.
 *
 * Scan-based, with a `media_usage` index table (task 63, migration 0041) holding the scan's
 * answer as rows: the unused filter and stats read rows instead of rescanning every post per
 * asset. The scan stays authoritative — a per-asset lookup refreshes that asset's rows first
 * and a full rebuild replaces the whole index — so a stale row can never block or allow a
 * delete wrongly. Stored files are named <id>.<ext> / <id>-<variant>.<ext>, so any reference
 * to an asset contains its id; matches are verified against the id boundary to avoid prefix noise.
 */

import { posix } from 'node:path';
import { eq, or, inArray, sql, type SQL } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { mediaAssets, menus, posts, postCustomFields, siteSettings, terms, users } from '../../db/schema.js';

export interface MediaReferrer {
  kind: 'post' | 'featured_image' | 'seo_image' | 'custom_field' | 'setting' | 'menu' | 'avatar' | 'term';
  /** Post id, or the setting key. */
  id: string;
  label: string;
}

export const MAX_REFERRERS = 20;

const KIND_ORDER: Record<MediaReferrer['kind'], number> = {
  featured_image: 0,
  seo_image: 1,
  post: 2,
  custom_field: 3,
  setting: 4,
  menu: 5,
  term: 6,
  avatar: 7,
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * The ids an asset's addresses may contain: its own id, plus the stored file
 * name's id when they differ (a file replaced before replace kept the existing
 * addresses was renamed to a fresh id, and embeds made since use that name).
 */
async function assetAddressIds(db: MayoDB, mediaId: string): Promise<string[]> {
  const { mediaAssets } = schemaFor(db);
  const row = await execGet(db.select({ fileName: mediaAssets.fileName }).from(mediaAssets).where(eq(mediaAssets.id, mediaId)));
  const ids = [mediaId];
  const stored = row ? posix.basename(row.fileName).match(UUID_RE)?.[0] : undefined;
  if (stored && stored.toLowerCase() !== mediaId.toLowerCase()) ids.push(stored);
  return ids;
}

/** Every place that references the asset, by scanning content (the authoritative answer). */
async function scanMediaReferrers(db: MayoDB, mediaId: string): Promise<MediaReferrer[]> {
  const { posts, postCustomFields, postRevisions, comments, siteSettings, menus, terms, users } = schemaFor(db);
  const out: MediaReferrer[] = [];
  const seen = new Set<string>();
  const push = (referrer: MediaReferrer) => {
    const key = `${referrer.kind}:${referrer.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(referrer);
  };
  const addressIds = await assetAddressIds(db, mediaId);
  // Addresses are case-insensitive in practice (a copied link may be upper-cased),
  // and LIKE is case-sensitive on PostgreSQL, so both sides are lowered.
  const needles = addressIds.map((a) => `%${escapeLike(a.toLowerCase())}%`);
  const mentions = (value: string | null | undefined) =>
    Boolean(value && addressIds.some((a) => value.toLowerCase().includes(a.toLowerCase())));
  const likeLower = (column: unknown, needle: string): SQL =>
    sql`lower(coalesce(${column as never}, '')) like ${needle}`;

  const featured = await execAll(
    db.select({ id: posts.id, title: posts.title }).from(posts).where(eq(posts.featuredImageId, mediaId))
  );
  for (const p of featured) push({ kind: 'featured_image', id: p.id, label: p.title });

  const rows = await execAll(
    db
      .select({ id: posts.id, title: posts.title, excerpt: posts.excerpt, ogImage: posts.ogImage, blocks: posts.contentBlocks })
      .from(posts)
      .where(or(...needles.flatMap((n) => [likeLower(posts.contentBlocks, n), likeLower(posts.excerpt, n), likeLower(posts.ogImage, n)])))
  );
  const postTitles = new Map<string, string>();
  for (const p of rows) {
    postTitles.set(p.id, p.title);
    if (mentions(p.ogImage)) push({ kind: 'seo_image', id: p.id, label: p.title });
    if (mentions(p.blocks) || mentions(p.excerpt)) push({ kind: 'post', id: p.id, label: p.title });
  }
  const titleOf = async (postIds: string[]): Promise<Map<string, string>> => {
    const missing = [...new Set(postIds)].filter((id) => !postTitles.has(id));
    if (missing.length > 0) {
      for (const p of await execAll(db.select({ id: posts.id, title: posts.title }).from(posts).where(inArray(posts.id, missing)))) {
        postTitles.set(p.id, p.title);
      }
    }
    return postTitles;
  };

  // An earlier version still names the file: restoring it must not find a broken picture.
  const revisionRows = await execAll(
    db.select({ postId: postRevisions.postId, blocks: postRevisions.contentBlocks }).from(postRevisions)
      .where(or(...needles.map((n) => likeLower(postRevisions.contentBlocks, n))))
  );
  if (revisionRows.length > 0) {
    const titles = await titleOf(revisionRows.map((r) => r.postId));
    for (const r of revisionRows) {
      if (mentions(r.blocks)) push({ kind: 'post', id: r.postId, label: `${titles.get(r.postId) ?? r.postId} (earlier version)` });
    }
  }

  // Approved and waiting comments are shown (or about to be); spam/trash comments are not content.
  const commentRows = await execAll(
    db.select({ postId: comments.postId, content: comments.content, status: comments.status }).from(comments)
      .where(or(...needles.map((n) => likeLower(comments.content, n))))
  );
  const liveComments = commentRows.filter((c) => c.status === 'approved' || c.status === 'pending');
  if (liveComments.length > 0) {
    const titles = await titleOf(liveComments.map((c) => c.postId));
    for (const c of liveComments) {
      if (mentions(c.content)) push({ kind: 'post', id: c.postId, label: `${titles.get(c.postId) ?? c.postId} (comment)` });
    }
  }

  const fields = await execAll(
    db
      .select({ postId: postCustomFields.postId })
      .from(postCustomFields)
      .where(or(...needles.map((n) => likeLower(postCustomFields.fieldValue, n))))
  );
  if (fields.length > 0) {
    const titles = new Map(
      (await execAll(
        db.select({ id: posts.id, title: posts.title }).from(posts).where(inArray(posts.id, [...new Set(fields.map((f) => f.postId))]))
      )).map((p) => [p.id, p.title])
    );
    for (const f of fields) push({ kind: 'custom_field', id: f.postId, label: titles.get(f.postId) ?? f.postId });
  }

  const settings = await execAll(
    db.select({ key: siteSettings.key }).from(siteSettings).where(or(...needles.map((n) => likeLower(siteSettings.value, n))))
  );
  for (const s of settings) {
    // Private working state (the last import's progress/report) is not content using the file.
    if (s.key === 'import_progress') continue;
    push({ kind: 'setting', id: s.key, label: s.key });
  }

  const menuRows = await execAll(
    db.select({ id: menus.id, name: menus.name, items: menus.itemsJson }).from(menus)
      .where(or(...needles.map((n) => likeLower(menus.itemsJson, n))))
  );
  for (const m of menuRows) if (mentions(m.items)) push({ kind: 'menu', id: m.id, label: m.name });

  const termRows = await execAll(
    db.select({ id: terms.id, name: terms.name, description: terms.description }).from(terms)
      .where(or(...needles.map((n) => likeLower(terms.description, n))))
  );
  for (const t of termRows) if (mentions(t.description)) push({ kind: 'term', id: t.id, label: t.name });

  const avatarRows = await execAll(
    db.select({ id: users.id, name: users.displayName, avatar: users.avatarUrl }).from(users)
      .where(or(...needles.map((n) => likeLower(users.avatarUrl, n))))
  );
  for (const u of avatarRows) if (mentions(u.avatar)) push({ kind: 'avatar', id: u.id, label: u.name });

  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

interface UsageRow {
  mediaId: string;
  kind: MediaReferrer['kind'];
  referrerId: string;
  label: string;
  updatedAt: string;
}

async function writeUsageRows(db: MayoDB, rows: UsageRow[]): Promise<void> {
  const { mediaUsage } = schemaFor(db);
  for (let i = 0; i < rows.length; i += 200) {
    await execRun(db.insert(mediaUsage).values(rows.slice(i, i + 200)));
  }
}

/**
 * Rebuilds the whole `media_usage` index from content in one scan of each
 * table. Returns how many rows and distinct assets the index now holds.
 */
export async function rebuildMediaUsageIndex(db: MayoDB): Promise<{ rows: number; assets: number }> {
  const { mediaAssets, mediaUsage, posts, postCustomFields, postRevisions, comments, siteSettings, menus, terms, users } = schemaFor(db);
  const now = new Date().toISOString();
  const byKey = new Map<string, UsageRow>();
  const add = (mediaId: string, kind: MediaReferrer['kind'], referrerId: string, label: string) => {
    const row: UsageRow = { mediaId, kind, referrerId: referrerId.slice(0, 191), label, updatedAt: now };
    const key = `${mediaId}|${kind}|${row.referrerId}`;
    if (!byKey.has(key)) byKey.set(key, row);
  };

  const assetRows = await execAll(db.select({ id: mediaAssets.id, fileName: mediaAssets.fileName }).from(mediaAssets));
  /** Any id an address may contain (asset id or stored-name id), lower-cased, to the asset id. */
  const addressToAsset = new Map<string, string>();
  for (const a of assetRows) {
    addressToAsset.set(a.id.toLowerCase(), a.id);
    const stored = posix.basename(a.fileName).match(UUID_RE)?.[0]?.toLowerCase();
    if (stored) addressToAsset.set(stored, a.id);
  }
  const scan = (value: string | null | undefined, kind: MediaReferrer['kind'], referrerId: string, label: string) => {
    if (!value) return;
    for (const m of value.matchAll(UUID_RE)) {
      const mediaId = addressToAsset.get(m[0].toLowerCase());
      if (mediaId) add(mediaId, kind, referrerId, label);
    }
  };

  const postRows = await execAll(
    db.select({ id: posts.id, title: posts.title, excerpt: posts.excerpt, featured: posts.featuredImageId, og: posts.ogImage, blocks: posts.contentBlocks }).from(posts)
  );
  const titles = new Map(postRows.map((p) => [p.id, p.title]));
  for (const p of postRows) {
    if (p.featured && addressToAsset.has(p.featured.toLowerCase())) {
      add(addressToAsset.get(p.featured.toLowerCase())!, 'featured_image', p.id, p.title);
    }
    scan(p.og, 'seo_image', p.id, p.title);
    scan(p.blocks, 'post', p.id, p.title);
    scan(p.excerpt, 'post', p.id, p.title);
  }
  for (const r of await execAll(db.select({ postId: postRevisions.postId, blocks: postRevisions.contentBlocks }).from(postRevisions))) {
    scan(r.blocks, 'post', r.postId, `${titles.get(r.postId) ?? r.postId} (earlier version)`);
  }
  for (const c of await execAll(db.select({ postId: comments.postId, content: comments.content, status: comments.status }).from(comments))) {
    if (c.status !== 'approved' && c.status !== 'pending') continue;
    scan(c.content, 'post', c.postId, `${titles.get(c.postId) ?? c.postId} (comment)`);
  }
  const fieldRows = await execAll(db.select({ postId: postCustomFields.postId, value: postCustomFields.fieldValue }).from(postCustomFields));
  for (const f of fieldRows) scan(f.value, 'custom_field', f.postId, titles.get(f.postId) ?? f.postId);
  const settingRows = await execAll(db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings));
  for (const s of settingRows) {
    if (s.key === 'import_progress') continue;
    scan(s.value, 'setting', s.key, s.key);
  }

  for (const m of await execAll(db.select({ id: menus.id, name: menus.name, items: menus.itemsJson }).from(menus))) {
    scan(m.items, 'menu', m.id, m.name);
  }
  for (const t of await execAll(db.select({ id: terms.id, name: terms.name, description: terms.description }).from(terms))) {
    scan(t.description, 'term', t.id, t.name);
  }
  for (const u of await execAll(db.select({ id: users.id, name: users.displayName, avatar: users.avatarUrl }).from(users))) {
    scan(u.avatar, 'avatar', u.id, u.name);
  }

  const rows = [...byKey.values()];
  await execTransaction(db, async (tx) => {
    await execRun(tx.delete(mediaUsage));
    await writeUsageRows(tx, rows);
  });
  return { rows: rows.length, assets: new Set(rows.map((r) => r.mediaId)).size };
}

/**
 * Returns up to `limit` places that still reference the asset. The asset's
 * index rows are refreshed from the scan first, then read back, so the
 * answer and the stored index always agree.
 */
export async function findMediaReferrers(
  db: MayoDB,
  mediaId: string,
  limit: number = MAX_REFERRERS
): Promise<MediaReferrer[]> {
  const { mediaAssets, mediaUsage } = schemaFor(db);
  const scanned = await scanMediaReferrers(db, mediaId);
  const exists = await execGet(db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.id, mediaId)));
  if (!exists) return scanned.slice(0, limit);
  const now = new Date().toISOString();
  await execTransaction(db, async (tx) => {
    await execRun(tx.delete(mediaUsage).where(eq(mediaUsage.mediaId, mediaId)));
    await writeUsageRows(
      tx,
      scanned.map((r) => ({ mediaId, kind: r.kind, referrerId: r.id.slice(0, 191), label: r.label, updatedAt: now }))
    );
  });
  const stored = await execAll(
    db
      .select({ kind: mediaUsage.kind, referrerId: mediaUsage.referrerId, label: mediaUsage.label })
      .from(mediaUsage)
      .where(eq(mediaUsage.mediaId, mediaId))
  );
  return stored
    .map((r) => ({ kind: r.kind, id: r.referrerId, label: r.label }))
    .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

/**
 * Every media id referenced anywhere findMediaReferrers looks (for the unused
 * filter and stats). Rebuilds the index first, then reads it, so the answer
 * is never stale and later per-asset lookups start from fresh rows.
 */
export async function findUsedMediaIds(db: MayoDB): Promise<Set<string>> {
  const { mediaUsage } = schemaFor(db);
  await rebuildMediaUsageIndex(db);
  const rows = await execAll(db.select({ mediaId: mediaUsage.mediaId }).from(mediaUsage));
  return new Set(rows.map((r) => r.mediaId.toLowerCase()));
}
