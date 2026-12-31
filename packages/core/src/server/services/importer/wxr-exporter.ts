import { and, asc, gt, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { blocksToHtml } from '../content/tiptap-html.js';

/** Mayo status -> WordPress post_status; `archived` has no WP equivalent and travels as `_mayo_status`. */
export const MAYO_TO_WP_STATUS: Record<string, string> = {
  published: 'publish',
  scheduled: 'future',
  pending: 'pending',
  private: 'private',
  draft: 'draft',
  trash: 'trash',
  archived: 'draft',
};

// Characters XML 1.0 forbids even inside CDATA.
const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function stripIllegal(value: string): string {
  return value.replace(XML_ILLEGAL_CHARS, '');
}

function escapeXml(value: string): string {
  return stripIllegal(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function postmeta(key: string, value: string): string {
  return `    <wp:postmeta><wp:meta_key>${escapeXml(key)}</wp:meta_key><wp:meta_value>${cdata(value)}</wp:meta_value></wp:postmeta>`;
}

function cdata(value: string): string {
  return `<![CDATA[${stripIllegal(value).replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`;
}

export interface WxrChunkOptions {
  /** Posts read from the database per step (default 200). */
  pageSize?: number;
}

/**
 * Exports site content (authors, categories, tags, posts/pages/CPTs, and comments)
 * as WordPress WXR 1.2 XML, as one string. Prefer {@link exportWxrChunks} for large sites.
 */
export async function exportWxrXml(db: MayoDB, siteUrl: string = 'http://localhost:4444'): Promise<string> {
  let out = '';
  for await (const part of exportWxrChunks(db, siteUrl)) out += part;
  return out;
}

/**
 * Same file as {@link exportWxrXml}, in parts: the head (authors, terms) first, then the posts
 * `pageSize` at a time with their terms and comments, then the closing tags. Only one page of
 * posts is in memory at once. Posts are read in the order of their id.
 */
export async function* exportWxrChunks(
  db: MayoDB,
  siteUrl: string = 'http://localhost:4444',
  options: WxrChunkOptions = {}
): AsyncGenerator<string> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? 200));
  const { comments, posts, postTerms, siteSettings, terms, users } = schemaFor(db);
  const [allSettings, allTerms, authorRows] = await Promise.all([
    execAll(db.select().from(siteSettings)),
    execAll(db.select().from(terms)),
    execAll(db.selectDistinct({ authorId: posts.authorId }).from(posts)),
  ]);
  // Only people who authored an exported post; other accounts' emails stay private.
  const authorIds = authorRows.map((r) => r.authorId);
  const allUsers =
    authorIds.length === 0
      ? []
      : await execAll(
          db
            .select({
              id: users.id,
              wpId: users.wpId,
              username: users.username,
              email: users.email,
              displayName: users.displayName,
            })
            .from(users)
            .where(inArray(users.id, authorIds))
        );

  const settingsMap = new Map(allSettings.map((s) => [s.key, s.value]));
  const siteTitle = settingsMap.get('site_title') ?? 'Mayo Site';
  const siteTagline = settingsMap.get('site_tagline') ?? '';

  const userById = new Map(allUsers.map((u) => [u.id, u]));
  const termById = new Map(allTerms.map((t) => [t.id, t]));

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" ?>',
    '<rss version="2.0"',
    '  xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/"',
    '  xmlns:content="http://purl.org/rss/1.0/modules/content/"',
    '  xmlns:wfw="http://wellformedweb.org/CommentAPI/"',
    '  xmlns:dc="http://purl.org/dc/elements/1.1/"',
    '  xmlns:wp="http://wordpress.org/export/1.2/">',
    '<channel>',
    `  <title>${escapeXml(siteTitle)}</title>`,
    `  <link>${escapeXml(siteUrl)}</link>`,
    `  <description>${escapeXml(siteTagline)}</description>`,
    `  <pubDate>${new Date().toUTCString()}</pubDate>`,
    '  <language>en-US</language>',
    '  <wp:wxr_version>1.2</wp:wxr_version>',
    `  <wp:base_site_url>${escapeXml(siteUrl)}</wp:base_site_url>`,
    `  <wp:base_blog_url>${escapeXml(siteUrl)}</wp:base_blog_url>`,
  ];

  allUsers.forEach((u, idx) => {
    lines.push(
      '  <wp:author>',
      `    <wp:author_id>${u.wpId ?? idx + 1}</wp:author_id>`,
      `    <wp:author_login>${escapeXml(u.username)}</wp:author_login>`,
      `    <wp:author_email>${escapeXml(u.email)}</wp:author_email>`,
      `    <wp:author_display_name>${cdata(u.displayName)}</wp:author_display_name>`,
      '  </wp:author>'
    );
  });

  allTerms.forEach((t, idx) => {
    const id = t.wpId ?? idx + 1;
    if (t.taxonomySlug === 'category') {
      lines.push(
        '  <wp:category>',
        `    <wp:term_id>${id}</wp:term_id>`,
        `    <wp:category_nicename>${escapeXml(t.slug)}</wp:category_nicename>`,
        `    <wp:cat_name>${cdata(t.name)}</wp:cat_name>`,
        '  </wp:category>'
      );
    } else if (t.taxonomySlug === 'post_tag') {
      lines.push(
        '  <wp:tag>',
        `    <wp:term_id>${id}</wp:term_id>`,
        `    <wp:tag_slug>${escapeXml(t.slug)}</wp:tag_slug>`,
        `    <wp:tag_name>${cdata(t.name)}</wp:tag_name>`,
        '  </wp:tag>'
      );
    } else {
      lines.push(
        '  <wp:term>',
        `    <wp:term_id>${id}</wp:term_id>`,
        `    <wp:term_taxonomy>${escapeXml(t.taxonomySlug)}</wp:term_taxonomy>`,
        `    <wp:term_slug>${escapeXml(t.slug)}</wp:term_slug>`,
        `    <wp:term_name>${cdata(t.name)}</wp:term_name>`,
        '  </wp:term>'
      );
    }
  });

  yield lines.join('\n') + '\n';

  let index = 0;
  let lastId: string | null = null;
  for (;;) {
    const page: Array<typeof posts.$inferSelect> = await execAll(
      db
        .select()
        .from(posts)
        .where(lastId === null ? undefined : gt(posts.id, lastId))
        .orderBy(asc(posts.id))
        .limit(pageSize)
    );
    if (page.length === 0) break;
    lastId = page[page.length - 1]!.id;
    const ids = page.map((p) => p.id);
    const [pagePostTerms, pageComments] = await Promise.all([
      execAll(db.select().from(postTerms).where(inArray(postTerms.postId, ids))),
      // Spam and trashed comments are not content; leave them (and their emails) out.
      execAll(
        db
          .select()
          .from(comments)
          .where(and(inArray(comments.postId, ids), inArray(comments.status, ['approved', 'pending'])))
      ),
    ]);

    const termsByPost = new Map<string, Array<typeof allTerms[number]>>();
    for (const pt of pagePostTerms) {
      const term = termById.get(pt.termId);
      if (!term) continue;
      const list = termsByPost.get(pt.postId) ?? [];
      list.push(term);
      termsByPost.set(pt.postId, list);
    }
    const commentsByPost = new Map<string, Array<typeof pageComments[number]>>();
    for (const c of pageComments) {
      const list = commentsByPost.get(c.postId) ?? [];
      list.push(c);
      commentsByPost.set(c.postId, list);
    }

    const out: string[] = [];
    for (const p of page) {
      const idx = index++;
      const author = userById.get(p.authorId);
      const html = blocksToHtml(p.contentBlocks);
      const wpStatus = MAYO_TO_WP_STATUS[p.status] ?? 'draft';
      const postLink = p.postTypeSlug === 'page' ? `${siteUrl}/${p.slug}` : `${siteUrl}/${p.postTypeSlug}/${p.slug}`;
      const postTermsList = termsByPost.get(p.id) ?? [];
      const postCommentsList = commentsByPost.get(p.id) ?? [];

      out.push(
        '  <item>',
        `    <title>${cdata(p.title)}</title>`,
        `    <link>${escapeXml(postLink)}</link>`,
        `    <dc:creator>${cdata(author?.username ?? 'admin')}</dc:creator>`,
        `    <content:encoded>${cdata(html)}</content:encoded>`,
        `    <excerpt:encoded>${cdata(p.excerpt ?? '')}</excerpt:encoded>`,
        `    <wp:post_id>${p.wpId ?? idx + 1}</wp:post_id>`,
        `    <wp:post_date>${escapeXml(p.publishedAt ?? p.createdAt)}</wp:post_date>`,
        `    <wp:post_name>${cdata(p.slug)}</wp:post_name>`,
        `    <wp:status>${cdata(wpStatus)}</wp:status>`,
        `    <wp:post_type>${cdata(p.postTypeSlug)}</wp:post_type>`,
        `    <wp:menu_order>${p.menuOrder ?? 0}</wp:menu_order>`
      );
      if (p.visibility !== 'public') out.push(postmeta('_mayo_visibility', p.visibility));
      if (p.status === 'archived') out.push(postmeta('_mayo_status', p.status));

      for (const t of postTermsList) {
        out.push(
          `    <category domain="${escapeXml(t.taxonomySlug)}" nicename="${escapeXml(t.slug)}">${cdata(t.name)}</category>`
        );
      }

      postCommentsList.forEach((c, cIdx) => {
        out.push(
          '    <wp:comment>',
          `      <wp:comment_id>${cIdx + 1}</wp:comment_id>`,
          `      <wp:comment_author>${cdata(c.authorName)}</wp:comment_author>`,
          `      <wp:comment_author_email>${escapeXml(c.authorEmail)}</wp:comment_author_email>`,
          `      <wp:comment_date>${escapeXml(c.createdAt)}</wp:comment_date>`,
          `      <wp:comment_content>${cdata(c.content)}</wp:comment_content>`,
          `      <wp:comment_approved>${c.status === 'approved' ? '1' : '0'}</wp:comment_approved>`,
          '    </wp:comment>'
        );
      });

      out.push('  </item>');
    }
    yield out.join('\n') + '\n';
  }

  yield ['</channel>', '</rss>', ''].join('\n');
}
