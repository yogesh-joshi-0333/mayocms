/**
 * @module services/content/author-vcard.ts
 * @description An author's public contact card (`/author/<username>.vcf`, vCard 4.0):
 * name, username, site, archive and feed addresses and the public picture. Only an
 * active author with at least one published public post has one — the same people
 * the sitemap lists — so a person who never published (or was suspended) is not
 * handed out as a contact. Never an email address. Null: no such author card.
 */

import { and, count, eq, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { authorVCard } from '../../../shared/seo.js';

export async function authorVCardDocument(siteUrl: string, siteTitle: string, username: string): Promise<string | null> {
  const { db } = getDatabase();
  const { posts, users } = schemaFor(db);
  const author = await execGet(
    db
      .select({ id: users.id, username: users.username, displayName: users.displayName, avatarUrl: users.avatarUrl, updatedAt: users.updatedAt })
      .from(users)
      .where(and(eq(users.username, username), eq(users.status, 'active')))
  );
  if (!author) return null;
  const [row] = await execAll(
    db
      .select({ total: count() })
      .from(posts)
      .where(
        and(
          eq(posts.authorId, author.id),
          eq(posts.postTypeSlug, 'post'),
          eq(posts.status, 'published'),
          ne(posts.visibility, 'members'),
          ne(posts.visibility, 'password')
        )
      )
  );
  if (Number(row?.total ?? 0) === 0) return null;
  return authorVCard({
    name: author.displayName || author.username,
    username: author.username,
    siteTitle,
    siteUrl,
    avatarUrl: author.avatarUrl,
    updatedAt: author.updatedAt,
  });
}
