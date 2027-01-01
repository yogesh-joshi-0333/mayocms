import { describe, expect, it } from 'vitest';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import { blocksToMarkdown } from '../../src/server/services/content/markdown-export.js';
import { blocksToMarkdown as blocksToMarkdownFile } from '../../src/server/services/importer/markdown-exporter.js';
import { decodeHtml } from '../../src/server/services/importer/html-entities.js';
import { parseGutenbergToTipTap, parseInlineHtml, type TipTapNode } from '../../src/server/services/importer/gutenberg-parser.js';
import { classicText } from '../../src/server/services/importer/wxr-content.js';

const text = (nodes: TipTapNode[] | undefined): string =>
  (nodes ?? []).map((n) => (n.type === 'hardBreak' ? '\n' : n.text ?? text(n.content))).join('');
const marks = (nodes: TipTapNode[], t: string) => nodes.find((n) => n.text === t)?.marks?.map((m) => m.type);
const para = (t: string): TipTapNode => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

describe('content that comes from another site', () => {
  it('leaves out tags it does not know and keeps their text', () => {
    const nodes = parseInlineHtml('A <span style="color:red">red</span> word, H<sub>2</sub>O and <u>a line</u> &lt;b&gt;');
    expect(text(nodes)).toBe('A red word, H2O and a line <b>');
    expect(marks(nodes, 'a line')).toEqual(['underline']);
  });

  it('reads characters written as names or numbers', () => {
    expect(decodeHtml('Tom &amp; Jerry &ndash; caf&eacute; &#8217;s &#x20AC;5 &unknown;')).toBe('Tom & Jerry – café ’s €5 &unknown;');
    const link = parseInlineHtml('<a href="https://x.example/?a=1&amp;b=2">go</a>')[0];
    expect(link?.marks?.[0]?.attrs?.href).toBe('https://x.example/?a=1&b=2');
  });

  it('never makes a link out of an address that runs code, written plainly or as numbers', () => {
    for (const href of ['javascript:alert(1)', '&#106;avascript:alert(1)', 'java&#10;script:alert(1)', 'data:text/html,x']) {
      expect(parseInlineHtml(`<a href="${href}">x</a>`)[0]?.marks ?? []).toEqual([]);
    }
  });

  it('keeps links, bold and line breaks of a post from the old editor', () => {
    const blocks = parseGutenbergToTipTap(classicText('Hello <strong>you</strong>, see <a href="https://x.example/">this</a>.\nSecond line\n\nNext one'));
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    expect(text(blocks[0]!.content)).toBe('Hello you, see this.\nSecond line');
    expect(marks(blocks[0]!.content!, 'you')).toEqual(['bold']);
    expect(marks(blocks[0]!.content!, 'this')).toEqual(['link']);
  });

  it('keeps a picture with its caption, and an apostrophe in its text', () => {
    const [caption, plain] = parseGutenbergToTipTap(
      classicText('[caption id="a" width="300"]<img src="/a.jpg" alt="A" /> The caption[/caption]\n\n<img src="/b.jpg" alt="Anna\'s garden">'),
    );
    expect(caption).toMatchObject({ type: 'image', attrs: { src: '/a.jpg', alt: 'The caption' } });
    expect(plain).toMatchObject({ type: 'image', attrs: { src: '/b.jpg', alt: "Anna's garden" } });
  });

  it('keeps the paragraphs and links of a quote, and who said it', () => {
    const [quote] = parseGutenbergToTipTap(
      '<!-- wp:quote --><blockquote><p>One <a href="https://x.example/">link</a>.</p><p>Two.</p><cite>Anna</cite></blockquote><!-- /wp:quote -->',
    );
    expect(quote!.content!.map((p) => text(p.content))).toEqual(['One link.', 'Two.', '— Anna']);
    expect(marks(quote!.content![0]!.content!, 'link')).toEqual(['link']);
  });

  it('brings buttons, galleries and the number a list starts at', () => {
    const blocks = parseGutenbergToTipTap(
      '<!-- wp:button --><div><a href="/shop?a=1&amp;b=2">Go <b>now</b></a></div><!-- /wp:button -->' +
        '<!-- wp:gallery --><figure><img src="/1.jpg" alt="one"/><img src="/2.jpg" alt=""/></figure><!-- /wp:gallery -->' +
        '<!-- wp:list {"ordered":true} --><ol start="4"><li>four</li></ol><!-- /wp:list -->',
    );
    expect(blocks[0]).toMatchObject({ type: 'button', attrs: { label: 'Go now', url: '/shop?a=1&b=2' } });
    expect(blocks[1]).toMatchObject({ type: 'gallery', attrs: { images: [{ url: '/1.jpg', alt: 'one' }, { url: '/2.jpg' }] } });
    expect(blocks[2]).toMatchObject({ type: 'orderedList', attrs: { start: 4 } });
  });

  it('leaves out notes like <!--more--> and empty lines at the ends', () => {
    const blocks = parseGutenbergToTipTap(classicText('One\n\n<!--more-->\nTwo\n<script>x()</script>\n\n<p>&nbsp;</p>'));
    expect(blocks.map((b) => text(b.content))).toEqual(['One', 'Two']);
  });

  it('keeps the caption of a table and an embed, and shows the title of a details block once', () => {
    const blocks = parseGutenbergToTipTap(
      '<!-- wp:table --><figure><table><tbody><tr><td>A</td></tr></tbody></table><figcaption>Prices</figcaption></figure><!-- /wp:table -->' +
        '<!-- wp:embed {"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"} --><figure><figcaption>A film</figcaption></figure><!-- /wp:embed -->' +
        '<!-- wp:details --><details><summary>More</summary><!-- wp:paragraph --><p>Hidden</p><!-- /wp:paragraph --></details><!-- /wp:details -->',
    );
    expect(blocks.map((b) => b.type)).toEqual(['table', 'paragraph', 'embed', 'details']);
    expect(text(blocks[1]!.content)).toBe('Prices');
    expect(blocks[2]!.attrs).toMatchObject({ title: 'A film' });
    expect(blocks[3]).toMatchObject({ attrs: { summary: 'More' }, content: [{ type: 'paragraph', content: [{ text: 'Hidden' }] }] });
  });

  it('does not show the text of a script or a style', () => {
    const blocks = parseGutenbergToTipTap('<p>Before</p><script>var a = "<p>no</p>";</script><style>p{color:red}</style><p>After</p>');
    expect(blocks.map((b) => text(b.content))).toEqual(['Before', 'After']);
  });

  it('reads a very large broken text in a moment', () => {
    const start = Date.now();
    for (const piece of ['<img ', '<div ', '[caption]', '<a href="', '\n ']) parseGutenbergToTipTap(classicText(piece.repeat(40_000)));
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});

describe('paragraphs that stand together in one block', () => {
  const two = [para('One.'), para('Two.')];

  it('do not run into each other on the site', () => {
    const list = { type: 'bulletList', content: [{ type: 'listItem', content: two }] };
    for (const block of [{ type: 'blockquote', content: two }, list]) {
      const html = blocksToHtml([block]);
      expect(html).toContain('One.');
      expect(html).not.toMatch(/One\.\s*Two\./);
    }
  });

  it('do not run into each other in Markdown, where a details block keeps its text', () => {
    const details = { type: 'details', attrs: { summary: 'More' }, content: [para('Hidden text')] };
    for (const md of [blocksToMarkdown([{ type: 'blockquote', content: two }, details], 'https://x.example'), blocksToMarkdownFile([{ type: 'blockquote', content: two }, details])]) {
      expect(md).not.toContain('One.Two.');
      expect(md).toContain('**More**');
      expect(md).toContain('Hidden text');
    }
  });
});
