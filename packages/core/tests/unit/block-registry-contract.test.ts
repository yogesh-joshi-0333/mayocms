import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BLOCK_REGISTRY,
  BLOCK_TYPES,
  INSERTABLE_BLOCKS,
  getBlockDefinition,
} from '../../src/shared/block-registry.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import {
  blockOutline,
  findHeadingSkips,
  groupInserterItems,
} from '../../src/admin/editor/editor-a11y.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const text = (value: string) => [{ type: 'text', text: value }];

describe('block registry is the one definition (task 59)', () => {
  it('registers every block the editor and validator know, with its attributes', () => {
    for (const name of ['footnote', 'toc', 'details', 'beforeAfter', 'video', 'audio']) {
      expect(getBlockDefinition(name), name).toBeDefined();
    }
    expect(Object.keys(getBlockDefinition('beforeAfter')!.attrs).sort()).toEqual(
      ['afterLabel', 'afterUrl', 'alt', 'beforeLabel', 'beforeUrl'],
    );
    expect(Object.keys(getBlockDefinition('video')!.attrs).sort()).toEqual(['poster', 'src', 'title']);
    expect(Object.keys(getBlockDefinition('audio')!.attrs).sort()).toEqual(['src', 'title']);
    expect(Object.keys(getBlockDefinition('details')!.attrs).sort()).toEqual(['open', 'summary']);
    expect(Object.keys(getBlockDefinition('toc')!.attrs).sort()).toEqual(['maxLevel', 'title']);
    expect(Object.keys(getBlockDefinition('footnote')!.attrs)).toEqual(['note']);
  });

  it('validator accepts each registered sample and refuses wrong attribute kinds', () => {
    for (const def of BLOCK_REGISTRY) {
      const node = { type: def.name, attrs: def.sampleAttrs ?? {}, content: def.sampleContent ?? [] };
      const wrapped = def.requiredParent === 'tableRow'
        ? [{ type: 'table', content: [{ type: 'tableRow', content: [node] }] }]
        : def.requiredParent === 'table'
          ? [{ type: 'table', content: [node] }]
          : def.name === 'footnote'
            ? [{ type: 'paragraph', content: [node] }]
            : [node];
      expect(validateContentBlocks(wrapped).valid, def.name).toBe(true);
    }
    expect(validateContentBlocks([{ type: 'video', attrs: { src: 42 } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'details', attrs: { summary: 'More', open: 'yes' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'toc', attrs: { title: 'Contents', maxLevel: '3' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'beforeAfter', attrs: { beforeUrl: '/a.jpg', afterUrl: '/b.jpg', alt: 7 } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'not-a-block' }]).valid).toBe(false);
    expect(new Set(BLOCK_TYPES).size).toBe(BLOCK_TYPES.length);
  });

  it('inserter list is the editor slash menu, in the order writers see it', () => {
    expect(INSERTABLE_BLOCKS.map((b) => b.id)).toEqual([
      'heading', 'list', 'numbered', 'quote', 'image', 'gallery', 'video', 'audio', 'beforeAfter',
      'hero', 'columns', 'button', 'callout', 'table', 'details', 'divider', 'toc',
      'embed', 'form', 'footnote', 'code',
    ]);
    for (const item of INSERTABLE_BLOCKS) {
      expect(BLOCK_TYPES, item.id).toContain(item.blockType);
      expect(getBlockDefinition(item.blockType)?.inserter?.id).toBe(item.id);
    }
  });

  it('every rendered block definition renders its sample to HTML', () => {
    const heading = { type: 'heading', attrs: { level: 2 }, content: text('Section') };
    for (const def of BLOCK_REGISTRY.filter((b) => b.rendered)) {
      const node = { type: def.name, attrs: def.sampleAttrs ?? {}, content: def.sampleContent ?? [] };
      // A contents list only shows when the document has headings to link to.
      const doc = def.name === 'toc' ? [node, heading] : [node];
      expect(blocksToHtml(doc as never).trim(), def.name).not.toBe('');
    }
    const footnoted = blocksToHtml([
      { type: 'paragraph', content: [...text('Claim'), { type: 'footnote', attrs: { note: 'Source' } }] },
    ] as never);
    expect(footnoted).toContain('mayo-footnotes');
    expect(footnoted).toContain('Source');
  });
});

describe('editor a11y for the newer blocks (task 58)', () => {
  it('list view names every newer block in plain words, never a bare "Block"', () => {
    const outline = blockOutline([
      { type: 'toc', attrs: { title: 'Contents', maxLevel: 3 } },
      { type: 'details', attrs: { summary: 'Shipping', open: false }, content: [{ type: 'paragraph', content: text('Ships in 2 days') }] },
      { type: 'beforeAfter', attrs: { beforeUrl: '/a.jpg', afterUrl: '/b.jpg', alt: 'Kitchen' } },
      { type: 'video', attrs: { src: '/clip.mp4', title: 'Demo' } },
      { type: 'audio', attrs: { src: '/song.mp3', title: 'Song' } },
      { type: 'embed', attrs: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Video' } },
    ]);
    expect(outline.map((o) => o.label)).toEqual([
      'Contents list: Contents',
      'Show more: Shipping',
      'Before / after pictures: Kitchen',
      'Video file: Demo',
      'Audio file: Song',
      'Embed: Video',
    ]);
  });

  it('heading notices cover the first heading and headings nested in other blocks', () => {
    const first = findHeadingSkips([{ type: 'heading', attrs: { level: 4 }, content: text('Deep start') }]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ blockIndex: 0, level: 4, previousLevel: 1 });

    const nested = findHeadingSkips([
      { type: 'heading', attrs: { level: 2 }, content: text('Start') },
      {
        type: 'details',
        attrs: { summary: 'More' },
        content: [{ type: 'heading', attrs: { level: 4 }, content: text('Hidden deep') }],
      },
    ]);
    expect(nested).toHaveLength(1);
    expect(nested[0]).toMatchObject({ blockIndex: 1, level: 4, previousLevel: 2 });
    expect(nested[0]!.message).toContain('Hidden deep');

    // A steady outline, including a nested Heading 3 after a Heading 2, stays quiet.
    expect(findHeadingSkips([
      { type: 'heading', attrs: { level: 2 }, content: text('Start') },
      { type: 'details', attrs: { summary: 'More' }, content: [{ type: 'heading', attrs: { level: 3 }, content: text('Detail') }] },
      { type: 'heading', attrs: { level: 2 }, content: text('Next') },
    ])).toEqual([]);
  });

  it('inserter search matches every typed word, in any order', () => {
    const items = INSERTABLE_BLOCKS.map((b) => ({ id: b.id, label: b.label, category: b.category, keywords: b.keywords }));
    const ids = (q: string) => groupInserterItems(items, q).flatMap((g) => g.items.map((i) => i.id));
    expect(ids('before after')).toEqual(['beforeAfter']);
    expect(ids('after before')).toEqual(['beforeAfter']);
    expect(ids('contents list')).toEqual(['toc']);
    expect(ids('video file')).toEqual(['video']);
    expect(ids('zzz nothing')).toEqual([]);
  });
});

describe('newer blocks are styled in the default and every free theme (task 67)', () => {
  it('video/audio figure and footnotes have styles wherever blocks render', () => {
    const shared = readFileSync(join(repoRoot, 'free-themes', '_shared', 'public', 'plugins.css'), 'utf8');
    expect(shared).toContain('.mayo-media');
    expect(shared).toContain('.mayo-footnotes');

    const themes = readdirSync(join(repoRoot, 'free-themes'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== '_shared')
      .map((e) => e.name);
    expect(themes.length).toBeGreaterThan(10);
    for (const theme of themes) {
      const css = theme === 'mac'
        ? readFileSync(join(repoRoot, 'free-themes', 'mac', 'public', 'mac', 'theme.css'), 'utf8')
        : readFileSync(join(repoRoot, 'free-themes', theme, 'public', theme, 'plugins.css'), 'utf8');
      expect(css, theme).toContain('.mayo-media');
      expect(css, theme).toContain('.mayo-footnotes');
      expect(css, theme).toContain('.mayo-toc');
      expect(css, theme).toContain('.mayo-details');
      expect(css, theme).toContain('.mayo-before-after');
    }

    const fallback = readFileSync(join(repoRoot, 'packages', 'core', 'themes', 'default', 'style.css'), 'utf8');
    expect(fallback).toContain('.mayo-media');
    expect(fallback).toContain('.mayo-footnotes');
  });
});
