import { describe, it, expect } from 'vitest';
import {
  renderInlineHtml,
  renderListItemHtml,
  sanitizeHref,
} from '../../themes/default/components/blocks/tiptap-html.js';

describe('TipTap Rich Text HTML Renderer & XSS Sanitizer', () => {
  it('renders bold, italic, strike, code, hardBreak, and safe links while escaping HTML', () => {
    const html = renderInlineHtml([
      { type: 'text', text: '<script>alert(1)</script> ', marks: [{ type: 'bold' }] },
      { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
      { type: 'hardBreak' },
      { type: 'text', text: 'code', marks: [{ type: 'code' }] },
      {
        type: 'text',
        text: 'safe link',
        marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
      },
      {
        type: 'text',
        text: 'evil link',
        marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
      },
    ]);

    expect(html).toContain('<strong>&lt;script&gt;alert(1)&lt;/script&gt; </strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<br />');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<a href="https://example.com" rel="noopener noreferrer">safe link</a>');
    expect(html).toContain('<a href="#" rel="noopener noreferrer">evil link</a>');
  });

  it('prints everything the editor can set: underline, and a numbered list that starts later', () => {
    const list = (start: number) => ({ type: 'orderedList', attrs: { start }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] }] });
    expect(renderInlineHtml([{ type: 'text', text: 'a', marks: [{ type: 'underline' }] }])).toBe('<u>a</u>');
    expect(renderInlineHtml([list(4)])).toBe('<ol class="ap-ol" start="4"><li>x</li></ol>');
    expect(renderListItemHtml({ type: 'listItem', content: [list(4)] })).toBe('<ol class="ap-ol" start="4"><li>x</li></ol>');
    expect(renderInlineHtml([list(1)])).toBe('<ol class="ap-ol"><li>x</li></ol>');
  });

  it('renders nested bullet lists and sanitizes unsafe URLs', () => {
    expect(sanitizeHref('javascript:alert(1)')).toBe('#');
    expect(sanitizeHref('data:text/html,<script>alert(1)</script>')).toBe('#');
    expect(sanitizeHref('/about')).toBe('/about');

    const liHtml = renderListItemHtml({
      type: 'listItem',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Parent' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Child' }] }],
            },
          ],
        },
      ],
    });
    expect(liHtml).toContain('Parent');
    expect(liHtml).toContain('<ul class="ap-ul"><li>Child</li></ul>');
  });
});
