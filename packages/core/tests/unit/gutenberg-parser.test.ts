import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { customPostTypes, posts, roles, taxonomies, terms, users } from '../../src/server/db/schema.js';
import { parseGutenbergToTipTap, parseInlineHtml } from '../../src/server/services/importer/gutenberg-parser.js';
import { importWxrXml } from '../../src/server/services/importer/wxr-importer.js';
import { eq } from 'drizzle-orm';

describe('Feature 4: Gutenberg / WXR Migration Compatibility', () => {
  it('converts Gutenberg blocks (heading, paragraph with marks, list, code, quote, image, separator) to TipTap JSON', () => {
    const gutenberg = `
<!-- wp:heading {"level":3} -->
<h3>Hello <strong>Gutenberg</strong></h3>
<!-- /wp:heading -->

<!-- wp:paragraph -->
<p>Visit <a href="https://mayo.devyogesh.com">Mayo</a> or <em>read</em> <code>docs</code>.</p>
<!-- /wp:paragraph -->

<!-- wp:list {"ordered":true} -->
<ol><li>First item</li><li>Second item</li></ol>
<!-- /wp:list -->

<!-- wp:quote -->
<blockquote class="wp-block-quote"><p>Simplicity is key.</p></blockquote>
<!-- /wp:quote -->

<!-- wp:code -->
<pre class="wp-block-code"><code>const x = 42;</code></pre>
<!-- /wp:code -->

<!-- wp:image {"url":"https://example.com/pic.webp"} -->
<figure class="wp-block-image"><img src="https://example.com/pic.webp" alt="Sample"/></figure>
<!-- /wp:image -->

<!-- wp:separator /-->
`;

    const nodes = parseGutenbergToTipTap(gutenberg);
    expect(nodes.map((n) => n.type)).toEqual([
      'heading',
      'paragraph',
      'orderedList',
      'blockquote',
      'codeBlock',
      'image',
      'horizontalRule',
    ]);

    expect(nodes[0]?.attrs?.level).toBe(3);
    expect(nodes[1]?.content?.some((c) => c.marks?.some((m) => m.type === 'link'))).toBe(true);
    expect(nodes[2]?.content?.length).toBe(2);
    expect(nodes[4]?.content?.[0]?.text).toBe('const x = 42;');
    expect(nodes[5]?.attrs).toEqual({ src: 'https://example.com/pic.webp', alt: 'Sample' });
  });

  it('rejects javascript: links in inline HTML and handles classic HTML without wp comments', () => {
    const inline = parseInlineHtml('<a href="javascript:alert(1)">bad</a> <strong>good</strong>');
    expect(inline.some((n) => n.marks?.some((m) => m.type === 'link'))).toBe(false);
    expect(inline.some((n) => n.marks?.some((m) => m.type === 'bold'))).toBe(true);

    const classic = parseGutenbergToTipTap('<h2>Classic Title</h2><p>Classic body</p><ul><li>One</li></ul>');
    expect(classic.map((n) => n.type)).toEqual(['heading', 'paragraph', 'bulletList']);
  });

  it('preserves structured Gutenberg blocks when importing WXR XML', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      db.insert(roles)
        .values({ id: 'super-admin', name: 'Super Admin', description: 'All permissions', isSystem: true })
        .run();
      db.insert(customPostTypes)
        .values({
          id: 'cpt-post',
          slug: 'post',
          singularName: 'Post',
          pluralName: 'Posts',
          isPublic: true,
          hasArchive: true,
          isSystem: true,
        })
        .run();
      db.insert(users)
        .values({
          id: 'u1',
          username: 'admin',
          email: 'admin@test.local',
          passwordHash: 'hash',
          displayName: 'Admin',
          roleId: 'super-admin',
        })
        .run();

      db.insert(taxonomies).values({ id: 'tax-category', slug: 'category', name: 'Categories', hierarchical: true }).run();

      const wxr = `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/">
  <channel>
    <item>
      <title>Gutenberg Post</title>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>gutenberg-post</wp:post_name>
      <content:encoded><![CDATA[<!-- wp:heading {"level":2} --><h2>Section</h2><!-- /wp:heading --><!-- wp:paragraph --><p>Body text</p><!-- /wp:paragraph -->]]></content:encoded>
      <excerpt:encoded><![CDATA[Short summary]]></excerpt:encoded>
    </item>
    <item>
      <title>Roses &amp; herbs: Anna&#8217;s guide</title>
      <wp:post_type>post</wp:post_type>
      <wp:status>publish</wp:status>
      <wp:post_name>roses-herbs</wp:post_name>
      <content:encoded><![CDATA[[caption id="a" width="300"]<a href="/x"><img src="/a.jpg" alt="roses" /></a> Roses in <em>June</em>[/caption]]]></content:encoded>
      <category domain="category" nicename="trees-shrubs"><![CDATA[Trees &amp; Shrubs]]></category>
    </item>
  </channel>
</rss>`;

      const report = await importWxrXml(db, wxr, 'u1');
      expect(report.errors).toEqual([]);
      expect(report.importedPosts).toBe(2);

      const post = db.select().from(posts).where(eq(posts.slug, 'gutenberg-post')).get();
      expect(post).toBeDefined();
      const blocks = JSON.parse(post!.contentBlocks) as Array<{ type: string }>;
      expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph']);

      const roses = db.select().from(posts).where(eq(posts.slug, 'roses-herbs')).get();
      expect(roses?.title).toBe('Roses & herbs: Anna’s guide');
      expect(JSON.parse(roses!.contentBlocks)).toEqual([{ type: 'image', attrs: { src: '/a.jpg', alt: 'Roses in June' } }]);
      expect(db.select().from(terms).where(eq(terms.slug, 'trees-shrubs')).get()?.name).toBe('Trees & Shrubs');
    } finally {
      close();
    }
  });
});
