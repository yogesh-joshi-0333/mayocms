import { describe, it, expect } from 'vitest';
import { blocksToHtml, highlightCode } from '../../src/server/services/content/tiptap-html.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { sanitizePluginHtml } from '../../src/server/services/content/html-sanitizer.js';
import { validateWidgets, renderWidgetsHtml } from '../../src/server/services/content/widgets.js';
import { wxrItemFingerprint } from '../../src/server/services/importer/wxr-importer.js';

describe('footnotes (task 67)', () => {
  const doc = [
    { type: 'paragraph', content: [
      { type: 'text', text: 'One' },
      { type: 'footnote', attrs: { note: 'First <note> & more' } },
      { type: 'text', text: ' two' },
      { type: 'footnote', attrs: { note: 'Second' } },
    ] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Later' }, { type: 'footnote', attrs: { note: 'Third' } }] },
  ];
  it('numbers notes in document order and appends a linked list', () => {
    const out = blocksToHtml(doc as never);
    expect(out).toContain('<sup id="fnref-1"><a href="#fn-1" aria-label="Footnote 1">1</a></sup>');
    expect(out).toContain('<sup id="fnref-3"><a href="#fn-3" aria-label="Footnote 3">3</a></sup>');
    expect(out).toContain('<section class="mayo-footnotes" aria-label="Footnotes"><ol>');
    expect(out).toContain('<li id="fn-1">First &lt;note&gt; &amp; more <a href="#fnref-1" aria-label="Back to footnote 1 reference">↩\ufe0e</a></li>');
    expect(out.indexOf('mayo-footnotes')).toBeGreaterThan(out.indexOf('Later'));
  });
  it('a note with no text renders nothing and takes no number', () => {
    const out = blocksToHtml([{ type: 'paragraph', content: [
      { type: 'footnote', attrs: { note: '  ' } },
      { type: 'footnote', attrs: { note: 'Real' } },
    ] }] as never);
    expect(out).toContain('fnref-1');
    expect(out).not.toContain('fnref-2');
  });
  it('validator accepts capped notes and refuses oversized or non-string notes', () => {
    expect(validateContentBlocks(doc).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'paragraph', content: [{ type: 'footnote', attrs: { note: 'x'.repeat(2001) } }] }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'paragraph', content: [{ type: 'footnote', attrs: { note: 42 } }] }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'paragraph', content: [{ type: 'footnote', attrs: { note: 'ok', evil: 1 } }] }]).valid).toBe(false);
  });
  it('sanitizer keeps only the footnote structure, never arbitrary ids', () => {
    const out = sanitizePluginHtml(blocksToHtml(doc as never));
    expect(out).toContain('<sup id="fnref-1"><a href="#fn-1"');
    expect(out).toContain('<li id="fn-1">');
    const evil = sanitizePluginHtml('<p id="x">a</p><sup id="admin">b</sup><a href="#fn-1" onclick="x()">c</a><a href="#other">d</a><section class="evil">e</section>');
    expect(evil).not.toContain('id="x"');
    expect(evil).not.toContain('id="admin"');
    expect(evil).not.toContain('onclick');
    expect(evil).toContain('<a href="#fn-1"');
    expect(evil).not.toContain('href="#other"');
    expect(evil).not.toContain('class="evil"');
  });
});

describe('code colours (task 67)', () => {
  it('highlights keywords, strings, comments and numbers with everything escaped', () => {
    const out = highlightCode('const s = "a<b"; // hi\nreturn 42;', 'javascript');
    expect(out).toContain('<span class="tok-keyword">const</span>');
    expect(out).toContain('<span class="tok-string">&quot;a&lt;b&quot;</span>');
    expect(out).toContain('<span class="tok-comment">// hi</span>');
    expect(out).toContain('<span class="tok-number">42</span>');
    expect(out).not.toContain('<b>');
  });
  it('unknown or absent language stays plain escaped text; block carries a safe language class', () => {
    expect(highlightCode('a < b', 'evil" onload="x')).toBe('a &lt; b');
    const out = blocksToHtml([{ type: 'codeBlock', attrs: { language: 'typescript' }, content: [{ type: 'text', text: 'let x = 1;' }] }] as never);
    expect(out).toContain('<pre><code class="language-typescript">');
    expect(out).toContain('tok-keyword');
    const plain = blocksToHtml([{ type: 'codeBlock', content: [{ type: 'text', text: 'a < b' }] }] as never);
    expect(plain).toBe('<pre><code>a &lt; b</code></pre>');
  });
  it('validator only allows known code languages', () => {
    expect(validateContentBlocks([{ type: 'codeBlock', attrs: { language: 'python' }, content: [] }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'codeBlock', attrs: { language: 'evil' }, content: [] }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'codeBlock', content: [] }]).valid).toBe(true);
  });
});

describe('widgets / sidebars (task 69)', () => {
  it('validates areas, types and caps; refuses raw HTML widgets and unsafe links', () => {
    const ok = validateWidgets({ sidebar: [{ type: 'text', title: 'About', text: 'Hello <b>' }], footer: [{ type: 'recent-posts', title: 'New', count: 3 }] });
    expect(ok.valid).toBe(true);
    expect(validateWidgets({ sidebar: [{ type: 'html', html: '<script>x</script>' }] }).valid).toBe(false);
    expect(validateWidgets({ nowhere: [] }).valid).toBe(false);
    expect(validateWidgets({ sidebar: [{ type: 'links', title: 'L', links: [{ label: 'X', url: 'javascript:alert(1)' }] }] }).valid).toBe(false);
    expect(validateWidgets({ sidebar: Array.from({ length: 21 }, () => ({ type: 'search', title: 'S' })) }).valid).toBe(false);
    expect(validateWidgets({ sidebar: [{ type: 'recent-posts', title: 'N', count: 99 }] }).valid).toBe(false);
  });
  it('renders escaped widgets; recent posts and categories come from supplied data', () => {
    const html = renderWidgetsHtml(
      [
        { type: 'text', title: 'About <me>', text: 'Line one\nLine <two>' },
        { type: 'search', title: 'Find' },
        { type: 'recent-posts', title: 'New', count: 2 },
        { type: 'categories', title: 'Topics' },
        { type: 'links', title: 'Elsewhere', links: [{ label: 'Site', url: 'https://example.com' }] },
      ] as never,
      { recentPosts: [{ title: 'First <post>', url: '/post/first' }, { title: 'Second', url: '/post/second' }, { title: 'Third', url: '/post/third' }],
        categories: [{ name: 'News & Views', url: '/category/news', count: 4 }] },
    );
    expect(html).toContain('About &lt;me&gt;');
    expect(html).toContain('Line one<br />Line &lt;two&gt;');
    expect(html).toContain('<form class="mayo-widget-search" action="/search" method="get" role="search">');
    expect(html).toContain('<a href="/post/first">First &lt;post&gt;</a>');
    expect(html).not.toContain('/post/third');
    expect(html).toContain('News &amp; Views</a> (4)');
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer">Site</a>');
    expect(html).not.toContain('<script');
  });
});

describe('WXR exact-repeat fingerprint (task 76)', () => {
  it('is stable for the same item and changes with content, title or status', () => {
    const a = wxrItemFingerprint({ postType: 'post', slug: 'hello', title: 'Hello', status: 'published', rawHtml: '<p>Hi</p>' });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(wxrItemFingerprint({ postType: 'post', slug: 'hello', title: 'Hello', status: 'published', rawHtml: '<p>Hi</p>' })).toBe(a);
    expect(wxrItemFingerprint({ postType: 'post', slug: 'hello', title: 'Hello', status: 'published', rawHtml: '<p>Changed</p>' })).not.toBe(a);
    expect(wxrItemFingerprint({ postType: 'post', slug: 'hello', title: 'Hello 2', status: 'published', rawHtml: '<p>Hi</p>' })).not.toBe(a);
    expect(wxrItemFingerprint({ postType: 'page', slug: 'hello', title: 'Hello', status: 'published', rawHtml: '<p>Hi</p>' })).not.toBe(a);
  });
});
