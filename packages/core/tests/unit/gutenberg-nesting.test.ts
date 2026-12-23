/**
 * Scan A10: a WordPress import must keep text that sits outside block comments, and nested blocks
 * (lists inside list items, groups inside groups) must be matched by depth, not by the first closer.
 */
import { describe, expect, it } from 'vitest';
import { parseGutenbergToTipTap, type TipTapNode } from '../../src/server/services/importer/gutenberg-parser.js';

const text = (n: TipTapNode | undefined): string =>
  !n ? '' : n.text ?? (n.content ?? []).map(text).join('');

describe('Gutenberg import: gaps and nesting', () => {
  it('keeps freeform text before, between and after blocks', () => {
    const wp = `Intro line written in the classic editor.

<!-- wp:paragraph -->
<p>Block one</p>
<!-- /wp:paragraph -->

Text between blocks

<p>A classic <strong>paragraph</strong></p>

<!-- wp:paragraph -->
<p>Block two</p>
<!-- /wp:paragraph -->
Closing words.`;
    const nodes = parseGutenbergToTipTap(wp);
    expect(nodes.map(text)).toEqual([
      'Intro line written in the classic editor.',
      'Block one',
      'Text between blocks',
      'A classic paragraph',
      'Block two',
      'Closing words.',
    ]);
    expect(nodes[3]?.content?.some((c) => c.marks?.some((m) => m.type === 'bold'))).toBe(true);
  });

  it('keeps a nested list (WordPress 6.1+ list-item blocks) in order and nested', () => {
    const wp = `<!-- wp:list -->
<ul><!-- wp:list-item -->
<li>One<!-- wp:list {"ordered":true} -->
<ol><!-- wp:list-item -->
<li>One A</li>
<!-- /wp:list-item -->

<!-- wp:list-item -->
<li>One B</li>
<!-- /wp:list-item --></ol>
<!-- /wp:list --></li>
<!-- /wp:list-item -->

<!-- wp:list-item -->
<li>Two</li>
<!-- /wp:list-item --></ul>
<!-- /wp:list -->

<!-- wp:paragraph -->
<p>After</p>
<!-- /wp:paragraph -->`;
    const nodes = parseGutenbergToTipTap(wp);
    expect(nodes.map((n) => n.type)).toEqual(['bulletList', 'paragraph']);
    const items = nodes[0]!.content!;
    expect(items.map((i) => text(i.content?.[0]))).toEqual(['One', 'Two']);
    const nested = items[0]!.content![1]!;
    expect(nested.type).toBe('orderedList');
    expect(nested.content!.map((i) => text(i))).toEqual(['One A', 'One B']);
    expect(JSON.stringify(nodes)).not.toContain('wp:');
    expect(text(nodes[1])).toBe('After');
  });

  it('keeps a nested list in classic HTML', () => {
    const nodes = parseGutenbergToTipTap('<ul><li>a<ul><li>a1</li><li>a2</li></ul></li><li>b</li></ul>');
    expect(nodes).toHaveLength(1);
    const items = nodes[0]!.content!;
    expect(items.map((i) => text(i.content?.[0]))).toEqual(['a', 'b']);
    expect(items[0]!.content![1]!.content!.map((i) => text(i))).toEqual(['a1', 'a2']);
  });

  it('matches nested groups by depth so nothing after the inner group is lost or duplicated', () => {
    const wp = `<!-- wp:group -->
<div class="wp-block-group"><!-- wp:group -->
<div class="wp-block-group"><!-- wp:heading -->
<h2>Inner title</h2>
<!-- /wp:heading --></div>
<!-- /wp:group -->

<!-- wp:paragraph -->
<p>Still in the outer group</p>
<!-- /wp:paragraph --></div>
<!-- /wp:group -->`;
    const nodes = parseGutenbergToTipTap(wp);
    expect(nodes.map((n) => n.type)).toEqual(['heading', 'paragraph']);
    expect(nodes.map(text)).toEqual(['Inner title', 'Still in the outer group']);
  });

  it('survives very deep nesting without a stack overflow', () => {
    const depth = 5000;
    const wp = '<!-- wp:group -->'.repeat(depth) + '<p>deep</p>' + '<!-- /wp:group -->'.repeat(depth);
    const nodes = parseGutenbergToTipTap(wp);
    expect(nodes.map(text)).toContain('deep');
    const list = '<ul><li>x'.repeat(depth) + '</li></ul>'.repeat(depth);
    expect(() => parseGutenbergToTipTap(list)).not.toThrow();
  });
});
