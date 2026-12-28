import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import ImageExtension from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import {
  CORE_BLOCKS,
  INTERNAL_RENDERER_BLOCKS,
  SLASH_MENU_ITEMS,
  blockAttrDefaults,
  getBlockDefinition,
  migrateBlock,
  migrateBlocks,
} from '../../src/shared/block-registry.js';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml, RENDERED_BLOCK_TYPES, LAYOUT_BLOCK_TYPES, type TipTapNode } from '../../src/server/services/content/tiptap-html.js';
import {
  ButtonBlock,
  CalloutBlock,
  ColumnsBlock,
  DesignBlock,
  FormEmbedBlock,
  GalleryBlock,
  HeroBlock,
  UnknownBlock,
} from '../../src/admin/editor/custom-blocks.js';

const text = (t: string) => ({ type: 'text', text: t });
const para = (t: string) => ({ type: 'paragraph', content: [text(t)] });
const cell = (type: string, t: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
  content: [para(t)],
});

/** One valid, renderable sample per core block, in a valid parent where one is required. */
const SAMPLES: Record<string, unknown[]> = {
  paragraph: [para('Hello')],
  heading: [{ type: 'heading', attrs: { level: 2 }, content: [text('Head')] }],
  blockquote: [{ type: 'blockquote', content: [para('Quoted')] }],
  codeBlock: [{ type: 'codeBlock', content: [text('code')] }],
  bulletList: [{ type: 'bulletList', content: [{ type: 'listItem', content: [para('Item')] }] }],
  orderedList: [{ type: 'orderedList', content: [{ type: 'listItem', content: [para('Item')] }] }],
  listItem: [{ type: 'bulletList', content: [{ type: 'listItem', content: [para('Item')] }] }],
  hardBreak: [{ type: 'paragraph', content: [text('a'), { type: 'hardBreak' }, text('b')] }],
  horizontalRule: [{ type: 'horizontalRule' }],
  image: [{ type: 'image', attrs: { src: '/uploads/a.png', alt: 'A' } }],
  hero: [{ type: 'hero', attrs: { title: 'Hi', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: '/start', version: 2 } }],
  callout: [{ type: 'callout', attrs: { variant: 'info', title: 'Note' }, content: [text('Careful')] }],
  gallery: [{ type: 'gallery', attrs: { images: [{ url: '/a.png', alt: 'A' }] } }],
  form: [{ type: 'form', attrs: { formSlug: 'contact-us' } }],
  columns: [{ type: 'columns', attrs: { columns: 2, items: ['One', 'Two'] } }],
  button: [{ type: 'button', attrs: { label: 'Buy', url: '/shop', style: 'primary' } }],
  rawHtml: [{ type: 'rawHtml', attrs: { html: '<p>Plugin</p>' } }],
  design: [{ type: 'design', attrs: { id: 'd1', html: '<p>Design</p>', css: '', project: null, layout: null } }],
  text: [para('Hello')],
  table: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Name')] }] }],
  tableRow: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'Tea')] }] }],
  tableHeader: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableHeader', 'Name')] }] }],
  tableCell: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('tableCell', 'Tea')] }] }],
};

describe('core block registry contract', () => {
  it('defines every core block once, with version, category, attrs, children and supports', () => {
    const names = CORE_BLOCKS.map((b) => b.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual(Object.keys(SAMPLES).sort());
    for (const def of CORE_BLOCKS) {
      expect(def.version, def.name).toBeGreaterThanOrEqual(1);
      expect(def.category, def.name).toBeTruthy();
      expect(def.label, def.name).toBeTruthy();
      expect(def.attrs, def.name).toBeTypeOf('object');
      expect(Array.isArray(def.allowedChildren), def.name).toBe(true);
      for (const child of def.allowedChildren) expect(names, `${def.name} child ${child}`).toContain(child);
      expect(def.supports.editor, def.name).toBeTruthy();
    }
  });

  it('every registry block validates and renders; unknown and internal-only blocks do not validate', () => {
    for (const def of CORE_BLOCKS) {
      expect(validateContentBlocks(SAMPLES[def.name]!), def.name).toEqual({ valid: true });
      expect(RENDERED_BLOCK_TYPES, def.name).toContain(def.name);
      expect(typeof blocksToHtml(SAMPLES[def.name] as TipTapNode[]), def.name).toBe('string');
    }
    expect(validateContentBlocks([{ type: 'futureBlock' }]).valid).toBe(false);
    // Server-made renderer blocks must never be claimable from stored JSON.
    for (const name of INTERNAL_RENDERER_BLOCKS) {
      expect(getBlockDefinition(name), name).toBeUndefined();
      expect(validateContentBlocks([{ type: name, attrs: { html: '<p>x</p>' } }]).valid, name).toBe(false);
    }
  });

  it('inserter (slash menu) is generated from the registry and keeps the existing menu', () => {
    expect(SLASH_MENU_ITEMS.map((i) => [i.id, i.label])).toEqual([
      ['heading', 'Heading'],
      ['list', 'Bullet List'],
      ['quote', 'Quote'],
      ['image', 'Image'],
      ['hero', 'Hero'],
      ['callout', 'Callout'],
      ['gallery', 'Gallery'],
      ['form', 'Form'],
      ['columns', 'Columns (2 or 3)'],
      ['button', 'Button'],
      ['table', 'Table'],
    ]);
    for (const item of SLASH_MENU_ITEMS) expect(getBlockDefinition(item.block), item.id).toBeTruthy();
    // Every block that declares an inserter entry appears exactly once in the menu.
    const declared = CORE_BLOCKS.filter((b) => b.supports.inserter).map((b) => b.name).sort();
    expect(SLASH_MENU_ITEMS.map((i) => i.block).sort()).toEqual(declared);
  });

  it('editor schema covers every registry block that claims editor support', () => {
    const schema = getSchema([
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      ImageExtension,
      HeroBlock,
      CalloutBlock,
      GalleryBlock,
      FormEmbedBlock,
      ColumnsBlock,
      ButtonBlock,
      DesignBlock,
      UnknownBlock,
      TableKit.configure({ table: { resizable: false } }),
    ]);
    const nodes = Object.keys(schema.nodes);
    for (const def of CORE_BLOCKS) {
      if (def.supports.editor === 'none') {
        expect(nodes, def.name).not.toContain(def.name);
      } else {
        expect(nodes, def.name).toContain(def.name);
      }
    }
    // Custom editor nodes take their attribute defaults from the registry.
    expect(blockAttrDefaults('hero')).toMatchObject({ title: 'Hero Headline', ctaLabel: 'Get Started', version: null });
    expect(blockAttrDefaults('columns')).toEqual({ columns: 2, items: ['Column 1', 'Column 2'] });
    expect(blockAttrDefaults('design')).toEqual({ id: '', html: '', css: '', project: null, layout: null });
  });

  it('layout renderer set is exactly the registry blocks flagged for it', () => {
    const flagged = CORE_BLOCKS.filter((b) => b.supports.layoutRenderer).map((b) => b.name).sort();
    expect([...LAYOUT_BLOCK_TYPES].sort()).toEqual(flagged);
    expect(flagged).toEqual(['button', 'callout', 'codeBlock', 'columns', 'gallery', 'hero', 'horizontalRule', 'image']);
  });
});

describe('block validation paths (422 BLOCK_INVALID source data)', () => {
  it('reports the path to the offending block and attribute', () => {
    const bad = validateContentBlocks([para('ok'), { type: 'button', attrs: { label: 'X', url: 'javascript:alert(1)' } }]);
    expect(bad).toMatchObject({ valid: false, path: 'blocks[1].attrs.url' });

    const nested = validateContentBlocks([
      { type: 'blockquote', content: [para('ok'), { type: 'nope' }] },
    ]);
    expect(nested).toMatchObject({ valid: false, path: 'blocks[0].content[1]' });

    const gallery = validateContentBlocks([
      { type: 'gallery', attrs: { images: [{ url: '/a.png' }, { url: 'javascript:alert(1)' }] } },
    ]);
    expect(gallery).toMatchObject({ valid: false, path: 'blocks[0].attrs.images[1].url' });

    const heading = validateContentBlocks([{ type: 'heading', attrs: { level: 9 }, content: [text('x')] }]);
    expect(heading).toMatchObject({ valid: false, path: 'blocks[0].attrs.level' });
  });

  it('stays at least as strict as before for unsafe and unknown input', () => {
    const invalid: unknown[][] = [
      [{ type: 'image', attrs: { src: 'javascript:alert(1)' } }],
      [{ type: 'image', attrs: { src: '//evil.example/a.png' } }],
      [{ type: 'button', attrs: { style: 'evil' } }],
      [{ type: 'columns', attrs: { columns: 4 } }],
      [{ type: 'columns', attrs: { items: ['a', 'b', 'c', 'd'] } }],
      [{ type: 'design', attrs: { id: 'bad id!', html: '<p>x</p>' } }],
      [{ type: 'hero', attrs: { title: 5 } }],
      [{ type: 'hero', attrs: { version: 99 } }],
      [{ type: 'hero', attrs: { version: '2' } }],
      [{ type: 'table', attrs: { onclick: 'x' }, content: [{ type: 'tableRow', content: [] }] }],
      [{ type: 'pluginForm', attrs: { plugin: 'x' } }],
      [{ type: 'serverHtml', attrs: { html: '<p>x</p>' } }],
    ];
    for (const blocks of invalid) {
      const r = validateContentBlocks(blocks);
      expect(r.valid, JSON.stringify(blocks)).toBe(false);
      if (!r.valid) expect(r.path, JSON.stringify(blocks)).toMatch(/^blocks/);
    }
  });
});

describe('per-block version and migrate()', () => {
  it('hero v1 (no version, null optionals) migrates to v2 and round-trips', () => {
    const v1 = { type: 'hero', attrs: { title: 'Hi', subtitle: null, ctaLabel: 'Go', ctaUrl: '/start' } };
    const v2 = migrateBlock(v1) as { type: string; attrs: Record<string, unknown> };
    expect(getBlockDefinition('hero')!.version).toBe(2);
    expect(v2.attrs).toEqual({ title: 'Hi', ctaLabel: 'Go', ctaUrl: '/start', version: 2 });
    // Round-trip: migrated block validates, renders byte-identical, and migrating again is a no-op.
    expect(validateContentBlocks([v2])).toEqual({ valid: true });
    expect(blocksToHtml([v2 as TipTapNode])).toBe(blocksToHtml([v1 as TipTapNode]));
    expect(migrateBlock(v2)).toEqual(v2);
    // The original is not mutated.
    expect(v1.attrs).toEqual({ title: 'Hi', subtitle: null, ctaLabel: 'Go', ctaUrl: '/start' });
  });

  it('migrateBlocks recurses, leaves unknown/plugin blocks and future versions untouched', () => {
    const blocks = [
      { type: 'blockquote', content: [{ type: 'hero', attrs: { title: 'Nested' } }] },
      { type: 'futureBlock', attrs: { a: 1 } },
      { type: 'hero', attrs: { title: 'Future', version: 99 } },
      para('plain'),
    ];
    const out = migrateBlocks(blocks) as Array<{ content?: Array<{ attrs?: unknown }> }>;
    expect(out[0]!.content![0]!.attrs).toEqual({ title: 'Nested', version: 2 });
    expect(out[1]).toEqual(blocks[1]);
    expect(out[2]).toEqual(blocks[2]);
    expect(out[3]).toEqual(blocks[3]);
  });
});

describe('XSS corpus over string attributes of every block', () => {
  const payloads = [
    '<script>alert(1)</script>',
    '"><svg onload=alert(1)>',
    "' onerror='alert(1)",
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    '"><img src=x onerror=alert(1)>',
    '</style><script>alert(1)</script>',
    'x" style="animation-name:x" onanimationend="alert(1)',
  ];
  const assertSafe = (html: string, where: string) => {
    expect(html, where).not.toMatch(/<script/i);
    expect(html, where).not.toMatch(/<svg/i);
    expect(html, where).not.toMatch(/(?:href|src)\s*=\s*"\s*javascript:/i);
    expect(html, where).not.toMatch(/(?:href|src)\s*=\s*'\s*javascript:/i);
    // Event-handler attributes on a real tag. Quoted values are stripped first: an escaped
    // payload inside alt="...&lt;svg onload=..." is inert text, not an attribute.
    const tagsOnly = html.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''");
    expect(tagsOnly, where).not.toMatch(/<[a-z][^>]*\son\w+\s*=/i);
  };

  it('no payload in any string attr (or text) reaches rendered output unescaped', () => {
    for (const def of CORE_BLOCKS) {
      for (const [attr, schema] of Object.entries(def.attrs)) {
        if (schema.kind !== 'string' && schema.kind !== 'url' && schema.kind !== 'enum') continue;
        for (const payload of payloads) {
          const sample = structuredClone(SAMPLES[def.name]!) as Array<Record<string, unknown>>;
          // Put the payload on the block itself where the sample is the block, else find it nested.
          const target = findBlock(sample, def.name);
          if (!target) continue;
          target.attrs = { ...((target.attrs as Record<string, unknown> | undefined) ?? {}), [attr]: payload };
          assertSafe(blocksToHtml(sample as TipTapNode[]), `${def.name}.attrs.${attr} = ${payload}`);
        }
      }
      // Text content and nested string arrays / image lists.
      for (const payload of payloads) {
        assertSafe(blocksToHtml([para(payload)] as TipTapNode[]), `paragraph text ${payload}`);
        assertSafe(
          blocksToHtml([{ type: 'columns', attrs: { columns: 2, items: [payload, payload] } }] as TipTapNode[]),
          `columns items ${payload}`,
        );
        assertSafe(
          blocksToHtml([{ type: 'gallery', attrs: { images: [{ url: payload, alt: payload }] } }] as TipTapNode[]),
          `gallery images ${payload}`,
        );
        assertSafe(
          blocksToHtml([
            { type: 'paragraph', content: [{ type: 'text', text: payload, marks: [{ type: 'link', attrs: { href: payload } }] }] },
          ] as TipTapNode[]),
          `link mark ${payload}`,
        );
      }
    }
  });
});

function findBlock(blocks: Array<Record<string, unknown>>, type: string): Record<string, unknown> | null {
  for (const b of blocks) {
    if (b.type === type) return b;
    if (Array.isArray(b.content)) {
      const found = findBlock(b.content as Array<Record<string, unknown>>, type);
      if (found) return found;
    }
  }
  return null;
}

describe('golden rendering (captured before the registry change)', () => {
  it('a representative post renders byte-identical', () => {
    const post = [
      { type: 'heading', attrs: { level: 2 }, content: [text('Title & <Co>')] },
      {
        type: 'paragraph',
        content: [
          text('Hello '),
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' link', marks: [{ type: 'link', attrs: { href: 'https://example.com/?a=1&b=2' } }] },
          { type: 'hardBreak' },
          text('next'),
        ],
      },
      { type: 'blockquote', content: [para('Quoted')] },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [para('One')] },
          {
            type: 'listItem',
            content: [
              para('Two'),
              { type: 'orderedList', content: [{ type: 'listItem', content: [para('Nested')] }] },
            ],
          },
        ],
      },
      { type: 'orderedList', content: [{ type: 'listItem', content: [para('First')] }] },
      { type: 'codeBlock', content: [text('if (a < b) { go(); }')] },
      { type: 'horizontalRule' },
      { type: 'image', attrs: { src: '/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666.webp', alt: 'A cat' } },
      { type: 'hero', attrs: { title: 'Hi', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: '/start' } },
      { type: 'callout', attrs: { variant: 'warning', title: 'Note' }, content: [text('Careful')] },
      { type: 'gallery', attrs: { images: [{ url: 'https://cdn.example.com/a.jpg', alt: 'A' }, { url: '/b.png', alt: '' }] } },
      { type: 'form', attrs: { formSlug: 'contact-us' } },
      { type: 'columns', attrs: { columns: 3, items: ['One', 'Two', 'Three'] } },
      { type: 'button', attrs: { label: 'Buy', url: '/shop', style: 'outline' } },
      {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell('tableHeader', 'Name')] },
          { type: 'tableRow', content: [cell('tableCell', 'Tea')] },
        ],
      },
      { type: 'rawHtml', attrs: { html: '<p>Plugin <strong>html</strong></p><script>alert(1)</script>' } },
      { type: 'design', attrs: { id: 'd1', html: '<p class="x">Design</p>', css: '.x{color:red}', project: null } },
    ];
    expect(validateContentBlocks(post)).toEqual({ valid: true });
    expect(blocksToHtml(post as TipTapNode[])).toBe(
      [
        '<h2>Title &amp; &lt;Co&gt;</h2>',
        '<p>Hello <strong>bold</strong><a href="https://example.com/?a=1&amp;b=2" rel="noopener noreferrer"> link</a><br />next</p>',
        '<blockquote>Quoted</blockquote>',
        '<ul class="ap-ul"><li>One</li><li>Two<ol class="ap-ol"><li>Nested</li></ol></li></ul>',
        '<ol class="ap-ol"><li>First</li></ol>',
        '<pre><code>if (a &lt; b) { go(); }</code></pre>',
        '<hr />',
        '<figure class="mayo-figure"><img src="/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666.webp" srcset="/uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666-med.webp 800w, /uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666-large.webp 1400w, /uploads/2026/12/0e4c2a5e-1111-4222-8333-944445555666.webp 1920w" sizes="(max-width: 860px) 100vw, 860px" alt="A cat" loading="lazy" /><figcaption>A cat</figcaption></figure>',
        '<section class="mayo-hero"><h2>Hi</h2><p>Sub</p><p><a href="/start">Go</a></p></section>',
        '<aside class="mayo-callout mayo-callout-warning"><p>Careful</p></aside>',
        '<div class="mayo-gallery"><figure><img src="https://cdn.example.com/a.jpg" alt="A" loading="lazy" /></figure><figure><img src="/b.png" alt="" loading="lazy" /></figure></div>',
        '',
        '<div class="mayo-columns mayo-columns-3"><div>One</div><div>Two</div><div>Three</div></div>',
        '<p class="mayo-button mayo-button-outline"><a href="/shop">Buy</a></p>',
        '<table><thead><tr><th scope="col">Name</th></tr></thead><tbody><tr><td>Tea</td></tr></tbody></table>',
        '<div class="mayo-plugin-html"><p>Plugin <strong>html</strong></p></div>',
        '<style>.mayo-design-d1 .x { color: red }</style><div class="mayo-design mayo-design-d1"><p class="x">Design</p></div>',
      ].join('\n'),
    );
  });
});
