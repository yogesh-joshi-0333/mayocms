import { describe, expect, it } from 'vitest';
import { parseFeed, parseGenericImport, parseMarkdownPost } from '../../src/server/services/importer/generic-import.js';
import { markdownToBlocks } from '../../src/server/services/importer/markdown.js';
import { blocksToMarkdown } from '../../src/server/services/importer/markdown-exporter.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { renderInlineHtml } from '../../src/server/services/content/tiptap-html.js';

type Blocks = ReturnType<typeof markdownToBlocks>;
const html = (blocks: unknown[]) => blocks.map((b) => renderInlineHtml((b as { content?: never }).content)).join('\n');
const words = (blocks: unknown) => [...JSON.stringify(blocks).matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('|');
const types = (blocks: Blocks) => blocks.map((b) => b.type);

describe('Markdown import', () => {
  it('reads a picture with a title, and a picture in the middle of a sentence', () => {
    expect(markdownToBlocks('![Layers](https://example.com/l.jpg "Golden layers")')).toEqual([
      { type: 'image', attrs: { src: 'https://example.com/l.jpg', alt: 'Layers' } },
    ]);
    const blocks = markdownToBlocks('Before ![Mid](https://example.com/m.jpg) after.');
    expect(types(blocks)).toEqual(['paragraph', 'image', 'paragraph']);
    expect(words(blocks)).toBe('Before | after.');
  });

  it('keeps addresses as links, and refuses unsafe ones', () => {
    const blocks = markdownToBlocks('See <https://example.com/a_b>, https://example.org/x. And [bad](javascript:alert(1)) [wiki](https://en.example.org/Bread_(food) "Bread").');
    const out = html(blocks);
    expect(out).toContain('href="https://example.com/a_b"');
    expect(out).toContain('href="https://example.org/x"');
    expect(out).toContain('href="https://en.example.org/Bread_(food)"');
    expect(JSON.stringify(blocks)).not.toContain('javascript:');
    expect(words(blocks)).toContain('bad');
  });

  it('puts an indented list inside its item, and code after the item it belongs to', () => {
    const list = markdownToBlocks('- one\n  - inner\n- two\n\n- three');
    expect(list).toHaveLength(1);
    const items = list[0]!.content as Blocks;
    expect(items).toHaveLength(3);
    expect(types(items[0]!.content as Blocks)).toEqual(['paragraph', 'bulletList']);
    const steps = markdownToBlocks('1. Install\n\n   ```sh\n   npm i\n   ```\n2. Run');
    expect(types(steps)).toEqual(['orderedList', 'codeBlock', 'orderedList']);
    expect(steps[2]).toMatchObject({ attrs: { start: 2 } });
    expect(words(steps)).toBe('Install|npm i|Run');
  });

  it('keeps line breaks, marks inside marks, and characters written with a backslash', () => {
    expect(html(markdownToBlocks('A line  \nbroken.'))).toMatch(/A line<br\s*\/?>broken\./);
    const marks = markdownToBlocks('**bold with *both* inside** and snake_case_name, 2 * 3 * 4, \\*stars\\* &amp; more');
    expect(words(marks)).toBe('bold with |both| inside| and snake_case_name, 2 * 3 * 4, *stars* & more');
    expect(JSON.stringify(marks)).toContain('"text":"both","marks":[{"type":"bold"},{"type":"italic"}]');
  });

  it('a script inside Markdown never survives', () => {
    const blocks = markdownToBlocks('<script>alert(1)</script>\n\nText <img src=x onerror=alert(2)> end\n\n<div onclick="x()">Box</div>');
    expect(JSON.stringify(blocks)).not.toMatch(/alert|onerror|onclick/);
    expect(words(blocks)).toContain('Box');
  });

  it('does not repeat the title as first heading, and reads date and address from the file name', () => {
    const post = parseMarkdownPost('# Rye bread\n\nText.', '2024-05-06-rye.md');
    expect(post).toMatchObject({ title: 'Rye bread', slug: 'rye', publishedAt: '2024-05-06T00:00:00.000Z' });
    expect(types(post.contentBlocks as Blocks)).toEqual(['paragraph']);
    expect(types(parseMarkdownPost('---\ntitle: Other\ntags:\n  - one\n  - "two"\n---\n# Rye\n').contentBlocks as Blocks)).toEqual(['heading']);
    expect(parseMarkdownPost('---\ntitle: Other\ntags:\n  - one\n  - "two"\n---\nx').tags).toEqual(['one', 'two']);
  });

  it('what the Markdown export writes comes back the same', () => {
    const source = '## Head\n\nA **bold** *it* ~~no~~ `code` [link](https://example.com)  \nnext\n\n- one\n  - two\n- three\n\n> quote\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n\n---';
    const blocks = markdownToBlocks(source);
    expect(validateContentBlocks(blocks).valid).toBe(true);
    expect(markdownToBlocks(blocksToMarkdown(blocks as never))).toEqual(blocks);
  });

  it('long and broken files stay fast', () => {
    for (const piece of ['*a ', '**a _b ', '[', '![a](', '`a``b', '<a ', '- a\n', '> ', '| a ', '~~x ', '[a](b "', '\\', '&#', '  - x\n    ', '#', '***', 'a\n', '> a\n']) {
      const start = performance.now();
      markdownToBlocks(piece.repeat(Math.ceil(400_000 / piece.length)));
      expect(performance.now() - start, piece).toBeLessThan(4000);
    }
  }, 60_000);
});

describe('other imports', () => {
  it('reads dates written day first, and says when a date is not understood', () => {
    const { posts } = parseGenericImport('title;date;status\nA;15/03/2024;published\nB;04/03/2024;published\n', 'csv');
    expect(posts.map((p) => p.publishedAt?.slice(0, 10))).toEqual(['2024-03-15', '2024-03-04']);
    expect(parseGenericImport('title,date\nA,03/15/2024\nB,03/04/2024\n', 'csv').posts.map((p) => p.publishedAt?.slice(0, 10))).toEqual(['2024-03-15', '2024-03-04']);
    const bad = parseGenericImport('title,date,status\nA,some day,published\n', 'csv');
    expect(bad.posts[0]).toMatchObject({ status: 'draft', publishedAt: null });
    expect(bad.errors[0]!.error).toContain('some day');
  });

  it('keeps paragraphs of a cell with Windows line ends', () => {
    expect(parseGenericImport('title,content\r\nA,"First.\r\n\r\nSecond."\r\n', 'csv').posts[0]!.contentBlocks).toHaveLength(2);
  });

  it('Ghost: links and pictures keep working, and the missing picture files are named', () => {
    const body = '<p>See <a href="__GHOST_URL__/about/">about</a></p><figure class="kg-card kg-image-card kg-card-hascaption"><img src="__GHOST_URL__/content/images/a.jpg" alt="Loaf" class="kg-image"><figcaption>Our loaf</figcaption></figure><div class="kg-card kg-callout-card"><div class="kg-callout-emoji">💡</div><div class="kg-callout-text">Use <b>steam</b>.</div></div>';
    const { posts, errors } = parseGenericImport(JSON.stringify({ db: [{ data: { posts: [{ id: '1', title: 'G', html: body, status: 'published' }] } }] }), 'ghost');
    const text = JSON.stringify(posts[0]!.contentBlocks);
    expect(text).toContain('"/about/"');
    expect(text).toContain('/content/images/a.jpg');
    expect(text).toContain('Our loaf');
    expect(text).toContain('💡 Use ');
    expect(errors[0]!.error).toContain('/content/images/');
  });

  it('a feed title encoded twice is read as words', () => {
    expect(parseFeed('<rss><channel><item><title>Feed &amp;amp; bread</title><description>x</description></item></channel></rss>')[0]!.title).toBe('Feed & bread');
  });
});
