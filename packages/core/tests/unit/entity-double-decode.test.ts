import { describe, expect, it } from 'vitest';
import { parseGutenbergToTipTap, parseInlineHtml } from '../../src/server/services/importer/gutenberg-parser.js';
import { decodeEntities, safeDesignUrl } from '../../src/server/services/content/design-sanitizer.js';

// Scan B22: an article that shows HTML code stores `&lt;` as `&amp;lt;`. Decoding `&amp;` first and
// `&lt;` afterwards turned it into a real `<`, so the shown code changed on import.
describe('HTML entities are decoded once (scan B22)', () => {
  it('keeps escaped entities in imported paragraphs, code blocks and image alt text', () => {
    const blocks = parseGutenbergToTipTap(`
<!-- wp:paragraph -->
<p>Write &amp;lt;b&amp;gt; for bold &amp;amp; &lt;i&gt; for italic.</p>
<!-- /wp:paragraph -->

<!-- wp:code -->
<pre class="wp-block-code"><code>echo "&amp;lt;div&amp;gt;" &amp;&amp; echo &amp;quot;x&amp;quot;</code></pre>
<!-- /wp:code -->

<!-- wp:image -->
<figure class="wp-block-image"><img src="https://example.test/a.png" alt="the &amp;lt;img&amp;gt; tag"/></figure>
<!-- /wp:image -->
`);
    const json = JSON.stringify(blocks);
    const paragraph = blocks.find((b) => b.type === 'paragraph');
    expect(paragraph?.content?.map((n) => n.text).join('')).toBe('Write &lt;b&gt; for bold &amp; <i> for italic.');
    const code = blocks.find((b) => b.type === 'codeBlock');
    expect(code?.content?.[0]?.text).toBe('echo "&lt;div&gt;" && echo &quot;x&quot;');
    expect(json).toContain('the &lt;img&gt; tag');
  });

  it('decodes inline text once', () => {
    const nodes = parseInlineHtml('a &amp;nbsp; b &amp;#39; c');
    expect(nodes.map((n) => n.text).join('')).toBe('a &nbsp; b &#39; c');
  });

  it('design sanitizer decodes attribute entities the way a browser does (once)', () => {
    expect(decodeEntities('&amp;lt;b&amp;gt; &amp;quot;')).toBe('&lt;b&gt; &quot;');
    expect(decodeEntities('&amp;#106;')).toBe('&#106;');
    expect(decodeEntities('&#106;avascript&colon; &lt;&#x3c;')).toBe('javascript: <<');
    expect(safeDesignUrl('https://example.test/?q=&amp;lt;b&amp;gt;')).toBe('https://example.test/?q=&lt;b&gt;');
    // Still refuses the encoded tricks.
    expect(safeDesignUrl('&#106;avascript:alert(1)')).toBeNull();
    expect(safeDesignUrl('java&#x09;script&colon;alert(1)')).toBeNull();
  });
});
