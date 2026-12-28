import { describe, it, expect } from 'vitest';
import { blocksToHtml, extractPlainText, renderInlineHtml, type TipTapNode } from '../../src/server/services/content/tiptap-html.js';

// Scan A11: the server renderer (HTML themes, WP API, WordPress export) dropped every block it did not know.
describe('blocksToHtml renders every editor block', () => {
  const html = (blocks: TipTapNode[]) => blocksToHtml(blocks);

  it('renders an image with alt text and a srcset for uploads', () => {
    const out = html([{ type: 'image', attrs: { src: '/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666.webp', alt: 'A "cat" <b>' } }]);
    expect(out).toContain('<figure class="mayo-figure"><img src="/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666.webp"');
    expect(out).toContain('alt="A &quot;cat&quot; &lt;b&gt;"');
    expect(out).toContain('srcset="/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666-med.webp 800w');
    expect(out).toContain('<figcaption>A &quot;cat&quot; &lt;b&gt;</figcaption>');
    expect(html([{ type: 'image', attrs: { src: 'javascript:alert(1)' } }])).toBe('');
  });

  it('renders a gallery and skips unsafe image URLs', () => {
    const out = html([
      { type: 'gallery', attrs: { images: [{ url: 'https://cdn.example.com/a.jpg', alt: 'A' }, { url: 'data:image/png;base64,xx' }, { url: '/b.png' }] } },
    ]);
    expect(out).toContain('<div class="mayo-gallery">');
    expect(out).toContain('<img src="https://cdn.example.com/a.jpg" alt="A" loading="lazy" />');
    expect(out).toContain('<img src="/b.png" alt="" loading="lazy" />');
    expect(out).not.toContain('data:');
  });

  it('renders a button as a link with a safe URL', () => {
    expect(html([{ type: 'button', attrs: { label: 'Buy <now>', url: '/shop', style: 'outline' } }])).toBe(
      '<p class="mayo-button mayo-button-outline"><a href="/shop">Buy &lt;now&gt;</a></p>',
    );
    expect(html([{ type: 'button', attrs: { label: 'X', url: 'javascript:alert(1)', style: 'evil"' } }])).toBe(
      '<p class="mayo-button mayo-button-primary"><a href="#">X</a></p>',
    );
  });

  it('renders columns with escaped text', () => {
    expect(html([{ type: 'columns', attrs: { columns: 3, items: ['One', '<Two>', 'Three', 'Four'] } }])).toBe(
      '<div class="mayo-columns mayo-columns-3"><div>One</div><div>&lt;Two&gt;</div><div>Three</div></div>',
    );
  });

  it('renders hero, callout, code block and horizontal rule', () => {
    const out = html([
      { type: 'hero', attrs: { title: 'Hi', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: 'javascript:x' } },
      { type: 'callout', attrs: { variant: 'warning', title: 'Note' }, content: [{ type: 'text', text: 'Careful <now>' }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'a < b' }] },
      { type: 'horizontalRule' },
      { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }] }] },
    ]);
    expect(out).toContain('<section class="mayo-hero"><h2>Hi</h2><p>Sub</p><p><a href="#">Go</a></p></section>');
    expect(out).toContain('<aside class="mayo-callout mayo-callout-warning"><p>Careful &lt;now&gt;</p></aside>');
    expect(out).toContain('<pre><code>a &lt; b</code></pre>');
    expect(out).toContain('<hr />');
    expect(out).toContain('<ul class="ap-ul"><li>Item</li></ul>');
  });
});

describe('deeply nested stored blocks', () => {
  const deepList = (depth: number): TipTapNode => {
    let node: TipTapNode = { type: 'paragraph', content: [{ type: 'text', text: 'bottom' }] };
    for (let i = 0; i < depth; i++) {
      node = { type: 'bulletList', content: [{ type: 'listItem', content: [node] }] };
    }
    return node;
  };

  it('renders and extracts text without overflowing the stack', () => {
    const deep = deepList(20_000);
    expect(() => blocksToHtml([deep])).not.toThrow();
    expect(typeof blocksToHtml([deep])).toBe('string');
    expect(() => renderInlineHtml([deep])).not.toThrow();
    expect(extractPlainText(deep)).toBe('bottom');
  });
});
