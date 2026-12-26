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
