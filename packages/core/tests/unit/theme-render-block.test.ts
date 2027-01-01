import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderBlockHtml } from '../../src/server/theme-api.js';

describe('renderBlockHtml: blocks a theme has no markup for', () => {
  it('draws them all, and answers null for a block nobody knows', () => {
    const headings = [{ id: 'prices', text: 'Prices', level: 2 }, { id: 'visit', text: 'Visit', level: 2 }];
    expect(renderBlockHtml({ type: 'toc', attrs: { title: 'Contents', maxLevel: 3 } }, { headings })).toContain('href="#prices"');
    expect(renderBlockHtml({ type: 'details', attrs: { summary: 'More <b>' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'In' }] }] })).toMatch(/<summary>More &lt;b&gt;<\/summary><p[^>]*>In<\/p>/);
    expect(renderBlockHtml({ type: 'beforeAfter', attrs: { beforeUrl: '/a.png', afterUrl: '/b.png' } })).toContain('display:flex');
    expect(renderBlockHtml({ type: 'video', attrs: { src: '/v.mp4' } })).toContain('<video controls');
    expect(renderBlockHtml({ type: 'design', attrs: { id: 'd', html: '<p>Hi</p><script>x</script>', css: '' } })).toMatch(/<p>Hi<\/p>(?!.*<script)/);
    expect(renderBlockHtml({ type: 'someday', attrs: {} })).toBeNull();
  });

  it('an embed loads only after a click, unless the post says otherwise', () => {
    const attrs = { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
    expect(renderBlockHtml({ type: 'embed', attrs })).not.toContain('<iframe');
    expect(renderBlockHtml({ type: 'embed', attrs: { ...attrs, clickToLoad: false } })).toContain('<iframe');
  });

  it('the free themes use it, and number footnotes through the whole text', () => {
    for (const kit of ['_shared', 'mac']) {
      const source = readFileSync(join(__dirname, '../../../../free-themes', kit, 'components/Blocks.astro'), 'utf8');
      expect(source).toContain('renderBlockHtml?.(block');
      expect(source).toContain('footnoteSectionHtml?.(footnotes)');
      expect(source).not.toMatch(/render(Inline|ListItem|Table)Html\([^,()]+\)/);
    }
  });
});
