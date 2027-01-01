import { describe, expect, it } from 'vitest';
import { blocksToMarkdown, postToMarkdown } from '../../src/server/services/importer/markdown-exporter.js';
import { parseMarkdownPost } from '../../src/server/services/importer/generic-import.js';
import { countEditorText, replaceInBlocks } from '../../src/admin/editor/editor-text-tools.js';

const para = (text: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});

describe('markdown export (task 67 leftover)', () => {
  it('renders headings, marks, safe links only, lists, quote, rule and code fence', () => {
    const md = blocksToMarkdown([
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hello *world*' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'A ' },
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'bad', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
          { type: 'text', text: ' ' },
          { type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'https://example.com/a b' } }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [para('one'), { type: 'bulletList', content: [{ type: 'listItem', content: [para('nested')] }] }] },
          { type: 'listItem', content: [para('two')] },
        ],
      },
      { type: 'blockquote', content: [para('quoted')] },
      { type: 'horizontalRule' },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'const x = ```;' }] },
    ]);
    expect(md).toContain('## Hello \\*world\\*');
    expect(md).toContain('**bold**');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('[ok](https://example.com/a%20b)');
    expect(md).toContain('- one\n  - nested\n- two');
    expect(md).toContain('> quoted');
    expect(md).toContain('---');
    expect(md).toContain('````ts\nconst x = ```;\n````');
  });

  it('renders tables, images, gallery, button, hero, callout, columns and embed as markdown', () => {
    const md = blocksToMarkdown([
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [{ type: 'tableHeader', content: [para('Name')] }, { type: 'tableHeader', content: [para('A|B')] }] },
          { type: 'tableRow', content: [{ type: 'tableCell', content: [para('x')] }, { type: 'tableCell', content: [para('y')] }] },
        ],
      },
      { type: 'image', attrs: { src: '/uploads/p.webp', alt: 'A [pic]' } },
      { type: 'image', attrs: { src: 'javascript:alert(1)', alt: 'no' } },
      { type: 'gallery', attrs: { images: [{ url: '/a.webp', alt: 'a' }, { url: '/b.webp', alt: '', decorative: true }] } },
      { type: 'button', attrs: { label: 'Go', url: '/contact' } },
      { type: 'hero', attrs: { title: 'Welcome', subtitle: 'Sub', ctaLabel: 'Start', ctaUrl: '/start' } },
      { type: 'callout', attrs: { variant: 'warning' }, content: [{ type: 'text', text: 'Careful' }] },
      { type: 'columns', attrs: { columns: 2, items: ['Left', 'Right'] } },
      { type: 'embed', attrs: { url: 'https://www.youtube.com/watch?v=abc', title: 'Video' } },
      { type: 'rawHtml', attrs: { html: '<p>Hi</p><script>alert(1)</script>' } },
    ]);
    expect(md).toContain('| Name | A\\|B |\n| --- | --- |\n| x | y |');
    expect(md).toContain('![A \\[pic\\]](/uploads/p.webp)');
    expect(md).not.toContain('javascript:');
    expect(md).toContain('![a](/a.webp)');
    expect(md).toContain('![](/b.webp)');
    expect(md).toContain('[Go](/contact)');
    expect(md).toContain('## Welcome');
    expect(md).toContain('> **Warning:** Careful');
    expect(md).toContain('Left');
    expect(md).toContain('[Video](https://www.youtube.com/watch?v=abc)');
    expect(md).toContain('Hi');
    expect(md).not.toContain('alert(1)');
    expect(md).not.toContain('<script');
  });

  it('post frontmatter round-trips through the markdown importer', () => {
    const md = postToMarkdown({
      title: 'My "Post": Test',
      slug: 'my-post',
      postTypeSlug: 'post',
      status: 'published',
      excerpt: 'Short: summary',
      publishedAt: '2026-03-04T00:00:00.000Z',
      contentBlocks: JSON.stringify([{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Head' }] }, para('Body text.')]),
    });
    const back = parseMarkdownPost(md, 'my-post.md');
    expect(back.title).toBe('My "Post": Test');
    expect(back.slug).toBe('my-post');
    expect(back.status).toBe('published');
    expect(back.excerpt).toBe('Short: summary');
    expect(JSON.stringify(back.contentBlocks)).toContain('Body text.');
  });

  it('never throws on junk or deeply nested blocks', () => {
    expect(blocksToMarkdown('not json')).toBe('');
    expect(blocksToMarkdown([{ type: 'paragraph', content: 'junk' } as never])).toBe('');
    let deep: Record<string, unknown> = para('bottom');
    for (let i = 0; i < 500; i++) deep = { type: 'blockquote', content: [deep] };
    expect(() => blocksToMarkdown([deep as never])).not.toThrow();
  });
});

describe('editor text tools', () => {
  it('counts words, characters and reading minutes across blocks, Gujarati included', () => {
    const counts = countEditorText([
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'નમસ્તે દુનિયા' }] },
      para('One two three.'),
      { type: 'image', attrs: { src: '/x.webp', alt: 'not counted words here' } },
    ]);
    expect(counts.words).toBe(5);
    expect(counts.characters).toBeGreaterThan(10);
    expect(counts.readingMinutes).toBe(1);
    expect(countEditorText([])).toEqual({ words: 0, characters: 0, readingMinutes: 0 });
    // Spaces at the edges and in a row count once, an emoji is one character.
    expect(countEditorText([para('  a 🌿   b ')])).toMatchObject({ words: 3, characters: 5 });
  });

  it('replace-all is case-aware, keeps marks, does not mutate the input, counts matches', () => {
    const blocks = [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Mayo mayo MAYO', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' and mayo.' },
        ],
      },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'mayo title' }] },
    ];
    const before = JSON.stringify(blocks);
    const insensitive = replaceInBlocks(blocks, 'mayo', 'CMS');
    expect(insensitive.count).toBe(5);
    expect(JSON.stringify(insensitive.blocks)).toContain('CMS CMS CMS');
    expect((insensitive.blocks[0] as { content: Array<{ marks?: unknown }> }).content[0]!.marks).toEqual([{ type: 'bold' }]);
    const sensitive = replaceInBlocks(blocks, 'mayo', 'CMS', { caseSensitive: true });
    expect(sensitive.count).toBe(3);
    expect(replaceInBlocks(blocks, '', 'x').count).toBe(0);
    expect(JSON.stringify(blocks)).toBe(before);
  });

  it('replace treats the search text literally, not as a pattern', () => {
    const result = replaceInBlocks([para('a.c abc aac')], 'a.c', 'X');
    expect(result.count).toBe(1);
    expect(JSON.stringify(result.blocks)).toContain('X abc aac');
  });
});
