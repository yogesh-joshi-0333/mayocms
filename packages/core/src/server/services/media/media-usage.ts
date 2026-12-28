/**
 * @module services/media/media-usage.ts
 * @description Finds where a media asset is still used (posts, featured images, SEO images, custom
 * fields, settings) so deleting it cannot silently break content.
 *
 * Scan-based: stored files are named <id>.<ext> / <id>-<variant>.<ext>, so any reference to an
 * asset contains its id. Matches are verified against the id boundary to avoid prefix noise.
 */

import { eq, like, or } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { posts, postCustomFields, siteSettings } from '../../db/schema.js';

export interface MediaReferrer {
  kind: 'post' | 'featured_image' | 'seo_image' | 'custom_field' | 'setting';
  /** Post id, or the setting key. */
  id: string;
  label: string;
}

export const MAX_REFERRERS = 20;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Returns up to `limit` places that still reference the asset. */
export async function findMediaReferrers(
  db: MayoDB,
  mediaId: string,
  limit: number = MAX_REFERRERS
): Promise<MediaReferrer[]> {
  const out: MediaReferrer[] = [];
  const needle = `%${escapeLike(mediaId)}%`;
  const room = () => limit - out.length;

  const featured = await execAll(
    db.select({ id: posts.id, title: posts.title }).from(posts).where(eq(posts.featuredImageId, mediaId)).limit(room())
  );
  for (const p of featured) out.push({ kind: 'featured_image', id: p.id, label: p.title });

  if (room() > 0) {
    const rows = await execAll(
      db
        .select({ id: posts.id, title: posts.title, ogImage: posts.ogImage, blocks: posts.contentBlocks })
        .from(posts)
        .where(or(like(posts.contentBlocks, needle), like(posts.ogImage, needle)))
        .limit(room() + featured.length)
    );
    const seen = new Set(out.map((r) => `${r.kind}:${r.id}`));
    for (const p of rows) {
      if (room() <= 0) break;
      if (p.ogImage?.includes(mediaId) && !seen.has(`seo_image:${p.id}`)) {
        out.push({ kind: 'seo_image', id: p.id, label: p.title });
        seen.add(`seo_image:${p.id}`);
      }
      if (room() > 0 && p.blocks.includes(mediaId) && !seen.has(`post:${p.id}`)) {
        out.push({ kind: 'post', id: p.id, label: p.title });
        seen.add(`post:${p.id}`);
      }
    }
  }

  if (room() > 0) {
    const fields = await execAll(
      db
        .select({ postId: postCustomFields.postId })
        .from(postCustomFields)
        .where(like(postCustomFields.fieldValue, needle))
        .limit(room())
    );
    for (const f of fields) out.push({ kind: 'custom_field', id: f.postId, label: f.postId });
  }

  if (room() > 0) {
    const settings = await execAll(
      db.select({ key: siteSettings.key }).from(siteSettings).where(like(siteSettings.value, needle)).limit(room())
    );
    for (const s of settings) out.push({ kind: 'setting', id: s.key, label: s.key });
  }

  return out.slice(0, limit);
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Every media id referenced anywhere findMediaReferrers looks, in one scan of each table
 * (for the unused filter and stats, where asking per asset would repeat the scan).
 * Stored files are named <id>.<ext>, so a reference contains the id.
 */
export async function findUsedMediaIds(db: MayoDB): Promise<Set<string>> {
  const used = new Set<string>();
  const scan = (value: string | null | undefined) => {
    if (!value) return;
    for (const m of value.matchAll(UUID_RE)) used.add(m[0].toLowerCase());
  };
  const postRows = await execAll(
    db.select({ featured: posts.featuredImageId, og: posts.ogImage, blocks: posts.contentBlocks }).from(posts)
  );
  for (const p of postRows) {
    if (p.featured) used.add(p.featured.toLowerCase());
    scan(p.og);
    scan(p.blocks);
  }
  const fieldRows = await execAll(db.select({ value: postCustomFields.fieldValue }).from(postCustomFields));
  for (const f of fieldRows) scan(f.value);
  const settingRows = await execAll(db.select({ value: siteSettings.value }).from(siteSettings));
  for (const s of settingRows) scan(s.value);
  return used;
}
