import { inArray } from 'drizzle-orm';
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

/**
 * Exports site content (authors, categories, tags, posts/pages/CPTs, and comments)
 * as WordPress WXR 1.2 XML.
 */
export async function exportWxrXml(db: MayoDB, siteUrl: string = 'http://localhost:4444'): Promise<string> {
  const { comments, posts, postTerms, siteSettings, terms, users } = schemaFor(db);
  const [allSettings, allTerms, allPosts, allPostTerms, allComments] = await Promise.all([
    execAll(db.select().from(siteSettings)),
    execAll(db.select().from(terms)),
    execAll(db.select().from(posts)),
    execAll(db.select().from(postTerms)),
    // Spam and trashed comments are not content; leave them (and their emails) out.
    execAll(db.select().from(comments).where(inArray(comments.status, ['approved', 'pending']))),
  ]);
  // Only people who authored an exported post; other accounts' emails stay private.
  const authorIds = [...new Set(allPosts.map((p) => p.authorId))];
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

  const termsByPost = new Map<string, Array<typeof allTerms[number]>>();
  for (const pt of allPostTerms) {
    const term = termById.get(pt.termId);
    if (!term) continue;
    const list = termsByPost.get(pt.postId) ?? [];
    list.push(term);
    termsByPost.set(pt.postId, list);
  }

  const commentsByPost = new Map<string, Array<typeof allComments[number]>>();
  for (const c of allComments) {
    const list = commentsByPost.get(c.postId) ?? [];
    list.push(c);
    commentsByPost.set(c.postId, list);
  }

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

  allPosts.forEach((p, idx) => {
    const author = userById.get(p.authorId);
    const html = blocksToHtml(p.contentBlocks);
    const wpStatus = MAYO_TO_WP_STATUS[p.status] ?? 'draft';
    const postLink = p.postTypeSlug === 'page' ? `${siteUrl}/${p.slug}` : `${siteUrl}/${p.postTypeSlug}/${p.slug}`;
    const postTermsList = termsByPost.get(p.id) ?? [];
    const postCommentsList = commentsByPost.get(p.id) ?? [];

    lines.push(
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
      `    <wp:post_type>${cdata(p.postTypeSlug)}</wp:post_type>`
    );
    if (p.visibility !== 'public') lines.push(postmeta('_mayo_visibility', p.visibility));
    if (p.status === 'archived') lines.push(postmeta('_mayo_status', p.status));

    for (const t of postTermsList) {
      lines.push(
        `    <category domain="${escapeXml(t.taxonomySlug)}" nicename="${escapeXml(t.slug)}">${cdata(t.name)}</category>`
      );
    }

    postCommentsList.forEach((c, cIdx) => {
      lines.push(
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

    lines.push('  </item>');
  });

  lines.push('</channel>', '</rss>', '');
  return lines.join('\n');
}
