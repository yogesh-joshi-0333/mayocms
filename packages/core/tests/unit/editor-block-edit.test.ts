import { describe, expect, it } from 'vitest';
import { blockForm } from '../../src/admin/editor/block-edit.js';
import { keptValue } from '../../src/admin/editor/custom-blocks.js';
import { typedLink } from '../../src/shared/typed-link.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';

/** What saving the dialog unchanged, or with these values, makes of the block. */
function saved(type: string, attrs: Record<string, unknown>, typed: Record<string, string> = {}) {
  const form = blockForm(type, attrs)!;
  return form.attrs({ ...Object.fromEntries(form.fields.map((f) => [f.name, f.defaultValue ?? ''])), ...typed });
}

describe('a link as typed', () => {
  it.each([
    ['example.com/shop', 'https://example.com/shop'],
    ['localhost.test:8080', 'https://localhost.test:8080'],
    ['https://example.com', 'https://example.com'],
    ['/contact', '/contact'],
    ['#prices', '#prices'],
    ['contact', '/contact'],
    ['hello@example.com', 'mailto:hello@example.com'],
    ['mailto:hello@example.com', 'mailto:hello@example.com'],
    ['tel:+4412345', 'tel:+4412345'],
    ['https://', ''],
    ['  ', ''],
  ])('%s becomes %s', (typed, link) => expect(typedLink(typed)).toBe(link));
});

describe('editing a block', () => {
  it('saving without a change keeps every block as it was', () => {
    const blocks: [string, Record<string, unknown>][] = [
      ['hero', { title: 'Hi', subtitle: 'a\nb', ctaLabel: 'Go', ctaUrl: '/go' }],
      ['hero', { title: 'Hi', subtitle: '', ctaLabel: '', ctaUrl: '#' }],
      ['columns', { columns: 3, items: ['a', 'b\nc', ''] }],
      ['button', { label: 'Go', url: 'https://example.com', style: 'outline' }],
      ['callout', { variant: 'warning', title: 'Mind the step' }],
      ['details', { summary: 'More', open: true }],
      ['toc', { title: 'Contents', maxLevel: 2 }],
      ['embed', { url: 'https://youtu.be/x', title: 'Film' }],
      ['form', { formSlug: 'contact' }],
      ['beforeAfter', { beforeUrl: '/a.png', afterUrl: '/b.png', beforeLabel: 'B', afterLabel: 'A', alt: 'x' }],
      ['video', { src: '/v.mp4', title: 'V', poster: '/p.png' }],
      ['audio', { src: '/a.mp3', title: 'A' }],
      ['footnote', { note: 'See page 4' }],
      ['image', { alt: 'A door', decorative: false }],
      ['image', { alt: '', decorative: true }],
      ['gallery', { images: [{ url: '/a.png', alt: 'a', decorative: false }, { url: '/b.png', alt: '', decorative: true }] }],
    ];
    for (const [type, attrs] of blocks) expect(saved(type, attrs), type).toEqual(attrs);
  });

  it('changes what was typed', () => {
    expect(saved('button', { label: 'Go', url: '#' }, { url: 'example.com' })).toMatchObject({ url: 'https://example.com' });
    expect(saved('columns', { columns: 2, items: ['a', 'b'] }, { columns: '3', text2: 'c' })).toEqual({ columns: 3, items: ['a', 'b', 'c'] });
    const images = [{ url: '/a.png', alt: 'a' }, { url: '/b.png', alt: 'b' }];
    expect(saved('gallery', { images }, { remove: '0', alt1: 'bee' })).toEqual({ images: [{ url: '/b.png', alt: 'bee', decorative: false }] });
  });

  it('offers nothing for plain text and for the visual design', () => {
    expect(blockForm('paragraph', {})).toBeNull();
    expect(blockForm('design', {})).toBeNull();
  });
});

it('reads back the values a copied block carries, and ignores anything else', () => {
  expect(keptValue('{"items":["a","b"]}', 'items')).toEqual(['a', 'b']);
  for (const bad of [null, '', 'null', '{broken']) expect(keptValue(bad, 'items')).toBeUndefined();
});

it('keeps the line breaks of a column and a hero on the site, escaped', () => {
  const html = blocksToHtml([
    { type: 'columns', attrs: { columns: 2, items: ['one\ntwo <b>', 'x'] } },
    { type: 'hero', attrs: { title: 'T', subtitle: 'a\nb' } },
  ]);
  expect(html).toContain('<div>one<br />two &lt;b&gt;</div>');
  expect(html).toContain('<p>a<br />b</p>');
});
