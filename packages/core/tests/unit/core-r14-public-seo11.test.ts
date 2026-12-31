import { describe, expect, it } from 'vitest';
import { speculationRules } from '../../src/shared/seo.js';
import { buildOpml } from '../../src/server/services/content/opml.js';
import { blocksToMarkdown, markdownPath } from '../../src/server/services/content/markdown-export.js';
import { isReservedPath } from '../../src/server/services/content/redirect-service.js';

describe('speculation rules (r14)', () => {
  it('prefetches same-site links moderately, never admin/api/search/query/download links', () => {
    const doc = speculationRules() as { prefetch: Array<{ source: string; eagerness: string; where: unknown }> };
    expect(doc.prefetch).toHaveLength(1);
    expect(doc.prefetch[0]!.source).toBe('document');
    expect(doc.prefetch[0]!.eagerness).toBe('moderate');
    const where = JSON.stringify(doc.prefetch[0]!.where);
    for (const excluded of ['/admin/*', '/api/*', '/setup/*', '/search', '/login', '/account', '/uploads/*', '/feed.xml', '\\\\?']) {
      expect(where).toContain(excluded);
    }
    expect(where).toContain('a[download]');
    expect(where).toContain('rel~=nofollow');
    // Prefetch only: prerendering could run page scripts and count as a visit.
    expect(JSON.stringify(doc)).not.toContain('prerender');
  });
});

describe('OPML feed directory (r14)', () => {
  it('escapes titles and addresses, caps outlines', () => {
    const xml = buildOpml('https://x.test/', 'Ann & Bo', [
      { text: 'News <daily>', htmlUrl: 'https://x.test/category/news', xmlUrl: 'https://x.test/category/news/feed.xml' },
    ]);
    expect(xml).toContain('<opml version="2.0">');
    expect(xml).toContain('<title>Ann &#38; Bo feeds</title>');
    expect(xml).toContain('text="News &#60;daily&#62;"');
    expect(xml).toContain('type="rss" version="RSS2"');
    expect(xml).toContain('xmlUrl="https://x.test/category/news/feed.xml"');
    const many = Array.from({ length: 600 }, (_, i) => ({ text: `F${i}`, htmlUrl: `https://x.test/${i}`, xmlUrl: `https://x.test/${i}/feed.xml` }));
    expect(buildOpml('https://x.test', 'S', many).match(/<outline /g)).toHaveLength(501); // 500 feeds + the parent outline
  });
});

describe('markdown export (r14)', () => {
  it('renders headings, marks, safe links, lists, code, tables and images; drops unsafe links', () => {
    const md = blocksToMarkdown(
      [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hello *world*' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Bold ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: '/about' } }] },
            { type: 'text', text: ' evil', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
          ],
        },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'a ``` b' }] },
        {
          type: 'table',
          content: [
            { type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A|B' }] }] }] },
            { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1' }] }] }] },
          ],
        },
        { type: 'image', attrs: { src: '/uploads/pic.webp', alt: 'A [pic]' } },
        { type: 'pluginForm', attrs: { formId: 'x' } },
      ],
      'https://x.test'
    );
    expect(md).toContain('## Hello \\*world\\*');
    expect(md).toContain('**Bold **');
    expect(md).toContain('[site](https://x.test/about)');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('- One');
    expect(md).toContain('````\na ``` b\n````');
    expect(md).toContain('| A\\|B |');
    expect(md).toContain('| --- |');
    expect(md).toContain('![A \\[pic\\]](https://x.test/uploads/pic.webp)');
    expect(md).not.toContain('pluginForm');
  });

  it('parses only post/page/custom .md addresses', () => {
    expect(markdownPath('/post/hello.md')).toEqual({ typeSlug: 'post', slug: 'hello' });
    expect(markdownPath('/about.md')).toEqual({ typeSlug: 'page', slug: 'about' });
    expect(markdownPath('/book/dune.md')).toEqual({ typeSlug: 'book', slug: 'dune' });
    expect(markdownPath('/post/hello')).toBeNull();
    expect(markdownPath('/a/b/c.md')).toBeNull();
    expect(markdownPath('/.md')).toBeNull();
    expect(markdownPath('/post/.md')).toBeNull();
  });

  it('reserves the new core addresses only', () => {
    expect(isReservedPath('/speculation-rules.json')).toBe(true);
    expect(isReservedPath('/opml.xml')).toBe(true);
    expect(isReservedPath('/opml-guide')).toBe(false);
    expect(isReservedPath('/speculation-rules-guide')).toBe(false);
  });
});
