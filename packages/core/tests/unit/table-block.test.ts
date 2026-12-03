import { describe, it, expect } from 'vitest';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml, tableHeaderSummary } from '../../src/server/services/content/tiptap-html.js';
import { sanitizePluginHtml } from '../../src/server/services/content/html-sanitizer.js';
import { parseGutenbergToTipTap } from '../../src/server/services/importer/gutenberg-parser.js';

const cellAttrs = { colspan: 1, rowspan: 1, colwidth: null, align: null };
const cell = (type: 'tableCell' | 'tableHeader', text: string, attrs: Record<string, unknown> = cellAttrs) => ({
  type,
  attrs,
  content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined }],
});
// The JSON TipTap's TableKit writes for insertTable({ rows: 2, cols: 2, withHeaderRow: true }), with text.
const table = (rows: unknown[] = []) => ({
  type: 'table',
  content: [
    { type: 'tableRow', content: [cell('tableHeader', 'Name'), cell('tableHeader', 'Price')] },
    { type: 'tableRow', content: [cell('tableCell', 'Tea'), cell('tableCell', '3')] },
    ...rows,
  ],
});

describe('Table block (G4)', () => {
  it('accepts the table JSON the editor writes, including colwidth arrays and spans', () => {
    expect(validateContentBlocks([table()])).toEqual({ valid: true });
    const spanned = { type: 'tableRow', content: [cell('tableCell', 'x', { colspan: 2, rowspan: 1, colwidth: [120, 80] })] };
    expect(validateContentBlocks([table([spanned])])).toEqual({ valid: true });
    expect(validateContentBlocks([{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a', {})] }] }])).toEqual({ valid: true });
    expect(validateContentBlocks([{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a', { align: 'center' })] }] }])).toEqual({ valid: true });
  });

  it('rejects bad structure and attributes', () => {
    const bad = (blocks: unknown[]) => expect(validateContentBlocks(blocks).valid).toBe(false);
    bad([cell('tableCell', 'orphan cell')]);
    bad([{ type: 'tableRow', content: [] }]);
    bad([{ type: 'table', content: [] }]);
    bad([{ type: 'table' }]);
    bad([{ type: 'table', content: [{ type: 'paragraph' }] }]);
    bad([{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'paragraph' }] }] }]);
    bad([{ type: 'table', attrs: { style: 'x' }, content: [{ type: 'tableRow', content: [] }] }]);
    bad([{ type: 'table', content: [{ type: 'tableRow', attrs: { onclick: 'x' }, content: [] }] }]);
    const row = (attrs: Record<string, unknown>) => [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a', attrs)] }] }];
    bad(row({ colspan: 0 }));
    bad(row({ colspan: 21 }));
    bad(row({ rowspan: 1.5 }));
    bad(row({ rowspan: '2' }));
    bad(row({ colwidth: 'wide' }));
    bad(row({ colwidth: [-1] }));
    bad(row({ colwidth: [100, 'x'] }));
    bad(row({ class: 'evil' }));
    bad(row({ align: 'justify;color:red' }));
    bad([{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'text', text: 'bare' }] }] }] }]);
  });

  it('renders a semantic table with thead, scoped headers, spans and escaped cell text', () => {
    const xss = { type: 'tableRow', content: [cell('tableHeader', 'Row head'), cell('tableCell', '<img src=x onerror=alert(1)>', { colspan: 2, rowspan: 1, colwidth: null })] };
    const html = blocksToHtml([table([xss])]);
    expect(html).toContain('<table><thead><tr><th scope="col">Name</th><th scope="col">Price</th></tr></thead><tbody>');
    expect(html).toContain('<tr><td>Tea</td><td>3</td></tr>');
    expect(html).toContain('<th scope="row">Row head</th><td colspan="2">&lt;img src=x onerror=alert(1)&gt;</td>');
    expect(html).not.toContain('<img');
    expect(html).toMatch(/<\/tbody><\/table>$/);
    expect(tableHeaderSummary(table() as never)).toBe('Name, Price');
  });

  it('renders a table without a header row as tbody only and ignores out-of-range spans', () => {
    const html = blocksToHtml([{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'a', { colspan: 999, rowspan: 1, colwidth: null })] }] }]);
    expect(html).toBe('<table><tbody><tr><td>a</td></tr></tbody></table>');
  });

  it('imports Gutenberg core/table and classic HTML tables', () => {
    const wp = `<!-- wp:table -->
<figure class="wp-block-table"><table><thead><tr><th>Plan</th><th>Cost</th></tr></thead><tbody><tr><td><strong>Pro</strong></td><td colspan="1">$5</td></tr><tr><td colspan="2"></td></tr></tbody></table></figure>
<!-- /wp:table -->`;
    const nodes = parseGutenbergToTipTap(wp);
    expect(nodes).toHaveLength(1);
    expect(validateContentBlocks(nodes)).toEqual({ valid: true });
    expect(blocksToHtml(nodes as never)).toBe(
      '<table><thead><tr><th scope="col">Plan</th><th scope="col">Cost</th></tr></thead><tbody><tr><td><strong>Pro</strong></td><td>$5</td></tr><tr><td colspan="2"></td></tr></tbody></table>'
    );

    const classic = parseGutenbergToTipTap('<p>Intro</p><table><tr><td>a</td><td>b</td></tr></table>');
    expect(classic.map((n) => n.type)).toEqual(['paragraph', 'table']);
    expect(validateContentBlocks(classic)).toEqual({ valid: true });
  });

  it('keeps table markup through the plugin content sanitizer but drops other attributes', () => {
    expect(sanitizePluginHtml('<table onclick="x"><tr><th scope="col" style="x">A</th><td colspan="2" rowspan="99" onmouseover="y">B</td></tr></table>')).toBe(
      '<table><tr><th scope="col">A</th><td colspan="2">B</td></tr></table>'
    );
  });
});
