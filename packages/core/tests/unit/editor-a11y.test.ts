import { describe, expect, it } from 'vitest';
import {
  slashMatches,
  blockOutline,
  findHeadingSkips,
  findMissingAlt,
  groupInserterItems,
  insertKindForMedia,
  insertedImageAlt,
  moveBlock,
  publishAltCheck,
  type InserterItem,
} from '../../src/admin/editor/editor-a11y.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (level: number, text: string) => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
});

describe('inserted image alt text', () => {
  it('never uses the file name as alt text', () => {
    expect(insertedImageAlt({ altText: null, originalName: 'IMG_2041-final.jpg' })).toEqual({
      alt: '',
      decorative: false,
      needsChoice: true,
    });
    expect(insertedImageAlt({ altText: '  ', originalName: 'photo.png' }).alt).toBe('');
  });

  it('keeps a description written in the media library, and honours the decorative flag', () => {
    expect(insertedImageAlt({ altText: 'A red door', originalName: 'door.jpg' })).toEqual({
      alt: 'A red door',
      decorative: false,
      needsChoice: true,
    });
    expect(insertedImageAlt({ altText: null, originalName: 'swirl.png', decorative: true })).toEqual({
      alt: '',
      decorative: true,
      needsChoice: false,
    });
  });
});

describe('inserting a file from the media library (U31)', () => {
  it('puts each file in as what it is, never as a broken picture', () => {
    expect(insertKindForMedia('image/webp')).toBe('image');
    expect(insertKindForMedia('image/svg+xml')).toBe('image');
    expect(insertKindForMedia('audio/mpeg')).toBe('audio');
    expect(insertKindForMedia('video/mp4')).toBe('video');
    expect(insertKindForMedia('application/pdf')).toBe('link');
  });
});

describe('missing alt text before publishing', () => {
  const blocks = [
    para('Intro'),
    { type: 'image', attrs: { src: '/uploads/a.jpg', alt: '' } },
    { type: 'image', attrs: { src: '/uploads/b.jpg', alt: '', decorative: true } },
    { type: 'image', attrs: { src: '/uploads/c.jpg', alt: 'A cat' } },
    {
      type: 'gallery',
      attrs: {
        images: [
          { url: '/uploads/d.jpg', alt: 'A dog' },
          { url: '/uploads/e.jpg' },
          { url: '/uploads/f.jpg', alt: '', decorative: true },
        ],
      },
    },
    { type: 'blockquote', content: [{ type: 'image', attrs: { src: '/uploads/g.jpg', alt: '  ' } }] },
  ];

  it('lists only images with no description that are not decorative, with their block position', () => {
    const missing = findMissingAlt(blocks);
    expect(missing.map((m) => [m.blockIndex, m.kind])).toEqual([
      [1, 'image'],
      [4, 'gallery'],
      [5, 'image'],
    ]);
    expect(missing[0]!.label).toContain('block 2');
  });

  it('lists a before/after block with no description, and only when it will render', () => {
    const pair = (attrs: Record<string, unknown>) => ({
      type: 'beforeAfter',
      attrs: { beforeUrl: '/uploads/before.jpg', afterUrl: '/uploads/after.jpg', ...attrs },
    });
    expect(findMissingAlt([para('Intro'), pair({ alt: '  ' })]).map((m) => [m.blockIndex, m.kind])).toEqual([
      [1, 'beforeAfter'],
    ]);
    expect(findMissingAlt([pair({ alt: 'The kitchen renovation' })])).toEqual([]);
    // The renderer shows nothing until both pictures are set, so an unfinished block is not listed.
    expect(findMissingAlt([{ type: 'beforeAfter', attrs: { beforeUrl: '/uploads/before.jpg', alt: '' } }])).toEqual([]);
    expect(publishAltCheck([pair({})], true).blocking).toBe(true);
  });

  it('warns but does not block by default; blocks only when the owner turned the setting on', () => {
    expect(publishAltCheck(blocks, false)).toMatchObject({ blocking: false });
    expect(publishAltCheck(blocks, false).missing).toHaveLength(3);
    expect(publishAltCheck(blocks, true)).toMatchObject({ blocking: true });
    expect(publishAltCheck([para('Text only')], true)).toEqual({ missing: [], blocking: false });
  });
});

describe('heading order notice', () => {
  it('flags a skipped level and stays quiet for a steady outline', () => {
    expect(findHeadingSkips([heading(2, 'Start'), heading(3, 'Detail'), heading(2, 'Next')])).toEqual([]);
    const skips = findHeadingSkips([para('x'), heading(2, 'Start'), heading(4, 'Too deep')]);
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({ blockIndex: 2, level: 4, previousLevel: 2 });
    expect(skips[0]!.message).toContain('Too deep');
  });
});

describe('list view outline and reorder', () => {
  it('labels blocks in plain words', () => {
    const outline = blockOutline([heading(2, 'Welcome'), para('Some words here'), { type: 'image', attrs: { src: '/x.jpg', alt: 'A door' } }, { type: 'gallery', attrs: { images: [{ url: '/a.jpg' }, { url: '/b.jpg' }] } }]);
    expect(outline.map((o) => o.label)).toEqual([
      'Heading 2: Welcome',
      'Paragraph: Some words here',
      'Image: A door',
      'Gallery: 2 images',
    ]);
  });

  it('moves a block up or down and ignores impossible moves', () => {
    const blocks = [para('one'), para('two'), para('three')];
    expect(moveBlock(blocks, 2, 0).map((b) => b.content[0].text)).toEqual(['three', 'one', 'two']);
    expect(moveBlock(blocks, 0, 2).map((b) => b.content[0].text)).toEqual(['two', 'three', 'one']);
    expect(moveBlock(blocks, 0, -1)).toEqual(blocks);
    expect(moveBlock(blocks, 9, 0)).toEqual(blocks);
    expect(blocks.map((b) => b.content[0].text)).toEqual(['one', 'two', 'three']);
  });

  it('handles a 500-block document', () => {
    const blocks = Array.from({ length: 500 }, (_, i) =>
      i % 10 === 0 ? { type: 'image', attrs: { src: `/uploads/${i}.jpg`, alt: '' } } : para(`Block ${i}`),
    );
    expect(blockOutline(blocks)).toHaveLength(500);
    expect(findMissingAlt(blocks)).toHaveLength(50);
    expect(moveBlock(blocks, 499, 0)[0]).toEqual(blocks[499]);
  });
});

describe('inserter panel', () => {
  const items: InserterItem[] = [
    { id: 'heading', label: 'Heading', category: 'Text', keywords: 'title h2' },
    { id: 'image', label: 'Image', category: 'Media', keywords: 'photo picture' },
    { id: 'gallery', label: 'Gallery', category: 'Media', keywords: 'photos grid' },
    { id: 'button', label: 'Button', category: 'Layout', keywords: 'link cta' },
  ];

  it('groups by category and searches labels and keywords', () => {
    expect(groupInserterItems(items, '').map((g) => g.category)).toEqual(['Text', 'Media', 'Layout']);
    expect(groupInserterItems(items, 'photo').flatMap((g) => g.items.map((i) => i.id))).toEqual(['image', 'gallery']);
    expect(groupInserterItems(items, 'zzz')).toEqual([]);
  });
});

describe('decorative flag in validation and rendering', () => {
  it('accepts a boolean decorative flag and rejects anything else', () => {
    expect(validateContentBlocks([{ type: 'image', attrs: { src: '/a.jpg', alt: '', decorative: true } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'image', attrs: { src: '/a.jpg', alt: '', decorative: 'yes' } }]).valid).toBe(false);
    expect(
      validateContentBlocks([{ type: 'gallery', attrs: { images: [{ url: '/a.jpg', alt: '', decorative: true }] } }]).valid,
    ).toBe(true);
    expect(
      validateContentBlocks([{ type: 'gallery', attrs: { images: [{ url: '/a.jpg', decorative: 1 }] } }]).valid,
    ).toBe(false);
  });

  it('renders a decorative image with empty alt and no caption, and escapes alt text', () => {
    const decorative = blocksToHtml([{ type: 'image', attrs: { src: '/a.jpg', alt: 'ignored', decorative: true } }]);
    expect(decorative).toContain('alt=""');
    expect(decorative).not.toContain('figcaption');
    const described = blocksToHtml([{ type: 'image', attrs: { src: '/a.jpg', alt: '"><script>alert(1)</script>' } }]);
    expect(described).not.toContain('<script>');
    expect(described).toContain('&quot;&gt;&lt;script&gt;');
  });
});

describe('slash menu search', () => {
  const items = [
    { label: 'Callout', keywords: 'note warning box' },
    { label: 'Form', keywords: 'contact signup fields' },
    { label: 'Footnote', keywords: 'note reference' },
    { label: 'Columns (2 or 3)', keywords: 'grid side by side' },
  ];
  const found = (q: string) => slashMatches(items, q).map((i) => i.label);
  it('lists everything first, then blocks whose name or keyword starts with the text', () => {
    expect(found('')).toHaveLength(4);
    expect(found('Fo')).toEqual(['Form', 'Footnote']);
    expect(found('note')).toEqual(['Callout', 'Footnote']);
    expect(found('orm')).toEqual([]);
  });
});
