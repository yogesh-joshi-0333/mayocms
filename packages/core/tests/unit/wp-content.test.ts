import { describe, expect, it } from 'vitest';
import { fromEditableHtml, toEditableHtml } from '../../src/server/services/content/wp-content.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';

const t = (text: string, ...marks: Array<{ type: string; attrs?: Record<string, unknown> }>) => ({ type: 'text', text, ...(marks.length ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });

const stored = [
  { type: 'heading', attrs: { level: 2 }, content: [t('Fish & chips <3')] },
  p(t('Read '), t('the guide', { type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }), t(' and '), t('this', { type: 'bold' }, { type: 'italic' })),
  { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('outer')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('inner'))] }] }] }] },
  { type: 'image', attrs: { src: '/uploads/a.png', alt: 'A "quoted" picture' } },
  { type: 'design', attrs: { id: 'd1', html: '<div>x</div>', css: '' } },
  { type: 'codeBlock', content: [t('if (a < b) {\n  go();\n}')] },
  p(t('underlined', { type: 'underline' })),
];

describe('WordPress content conversion', () => {
  it('unchanged content keeps the stored blocks exactly', () => {
    const html = toEditableHtml(stored);
    expect(html).toContain('<!-- mayo:block 4 -->');
    expect(fromEditableHtml(html, stored)).toBe(stored);
    expect(fromEditableHtml(`\r\n${html.replaceAll('\n', '\r\n')}\n`, stored)).toBe(stored);
  });

  it('edited content keeps formatting and the blocks HTML cannot describe', () => {
    const blocks = fromEditableHtml(`${toEditableHtml(stored)}\n<p>Added.</p>`, stored);
    expect(blocks).toEqual([...stored, p(t('Added.'))]);
  });

  it('keeps underline and the first number of a list when another tool saves the post', () => {
    const html = '<p><u>one</u></p>\n<ol start="4"><li>four</li></ol>';
    const blocks = fromEditableHtml(html);
    expect(blocks[1]?.attrs).toEqual({ start: 4 });
    expect(toEditableHtml(blocks)).toBe(html);
  });

  it('reads Gutenberg and classic HTML, and escapes nothing twice', () => {
    const blocks = fromEditableHtml(
      '<!-- wp:heading --><h2 class="wp-block-heading">One &amp; two</h2><!-- /wp:heading -->\n' +
        '<!-- wp:list --><ul><li>a <u>under</u><br/>next</li><li><a href="/b">b</a></ul><!-- /wp:list -->\n' +
        '<figure><img src="/uploads/x.png" alt="X"/></figure>\n' +
        '<table><tbody><tr><th>Name</th></tr><tr><td colspan="2">Ada</td></tr></tbody></table>\n' +
        'First loose line\n\nSecond loose line with <em>stress</em>'
    );
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'bulletList', 'image', 'table', 'paragraph', 'paragraph']);
    expect(blocks[0]).toEqual({ type: 'heading', attrs: { level: 2 }, content: [t('One & two')] });
    expect(JSON.stringify(blocks[1])).toContain('"a "');
    expect(JSON.stringify(blocks[1])).toContain('under');
    expect(JSON.stringify(blocks[1])).not.toContain('u>');
    expect(blocks[5]).toEqual(p(t('Second loose line with '), t('stress', { type: 'italic' })));
    expect(validateContentBlocks(blocks)).toEqual({ valid: true });
  });

  it('drops scripts and unsafe addresses', () => {
    const blocks = fromEditableHtml('<p><a href="javascript:alert(1)">click</a><img src="data:text/html,x"></p><script>alert(1)</script><style>a{}</style>');
    expect(blocks).toEqual([p(t('click'))]);
  });

  it('survives broken and very deep HTML', () => {
    expect(() => fromEditableHtml(`${'<div>'.repeat(5000)}x<p <b></i></ul><li>`)).not.toThrow();
  });

  it('survives stored blocks nested far beyond the validator limit', () => {
    type N = { type: string; content?: N[] };
    let deep: N = { type: 'paragraph', content: [{ type: 'text' }] };
    for (let i = 0; i < 20_000; i++) {
      deep = { type: 'bulletList', content: [{ type: 'listItem', content: [deep] }] };
    }
    // Too deep to describe as HTML: it travels as a placeholder, keeping the stored block.
    expect(toEditableHtml([deep])).toBe('<!-- mayo:block 0 -->');
    expect(() => fromEditableHtml('<p>new</p>', [deep])).not.toThrow();
  });
});
