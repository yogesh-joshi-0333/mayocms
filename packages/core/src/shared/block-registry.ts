/**
 * @module shared/block-registry.ts
 * @description The one definition of every content block (task 59): name, version, category,
 * attribute kinds, allowed children, renderer/inserter presence. The server validator derives
 * its allowed types and generic attribute checks from here, the editor inserter/slash menu is
 * built from `INSERTABLE_BLOCKS`, and a contract test renders every insertable block, so adding
 * a block in one place (plus its renderer case) cannot silently drift from the other lists.
 * Shared by admin and server: no Node or DOM APIs in this file.
 */

export type BlockAttrKind = 'string' | 'boolean' | 'number' | 'url' | 'array' | 'object';

export interface BlockAttrSpec {
  kind: BlockAttrKind;
  /** Allowed values for a string attribute (enum). */
  values?: readonly string[];
  /** Longest allowed string, when the block caps it. */
  maxLength?: number;
}

export interface BlockInserterEntry {
  /** Slash-menu / inserter id (stable; some predate the block name, e.g. `list`). */
  id: string;
  label: string;
  category: string;
  keywords: string;
}

export interface BlockDefinition {
  name: string;
  /** Attribute schema version; bump when attrs change shape and add a step in migrateBlockAttrs. */
  version: number;
  category: 'Text' | 'Media' | 'Layout' | 'Interactive' | 'Structure';
  attrs: Record<string, BlockAttrSpec>;
  /** Child block types allowed inside, when restricted (tables). */
  allowedChildren?: readonly string[];
  /** Parent block type this block must sit inside, when restricted. */
  requiredParent?: string;
  /** True when blocksToHtml renders this type itself (not only through its children). */
  rendered: boolean;
  /** Slash-menu entry, when a writer can insert the block directly. */
  inserter?: BlockInserterEntry;
  /** A minimal valid example, used by the registry contract test. */
  sampleAttrs?: Record<string, unknown>;
  sampleContent?: Array<Record<string, unknown>>;
}

const str: BlockAttrSpec = { kind: 'string' };
const url: BlockAttrSpec = { kind: 'url' };
const text = (value: string) => [{ type: 'text', text: value }];

export const BLOCK_REGISTRY: readonly BlockDefinition[] = [
  { name: 'paragraph', version: 1, category: 'Text', attrs: {}, rendered: true, sampleContent: text('Hello') },
  {
    name: 'heading', version: 1, category: 'Text', rendered: true,
    attrs: { level: { kind: 'number' } },
    inserter: { id: 'heading', label: 'Heading', category: 'Text', keywords: 'title h2 subtitle' },
    sampleAttrs: { level: 2 }, sampleContent: text('Heading'),
  },
  {
    name: 'blockquote', version: 1, category: 'Text', attrs: {}, rendered: true,
    inserter: { id: 'quote', label: 'Quote', category: 'Text', keywords: 'blockquote citation' },
    sampleContent: [{ type: 'paragraph', content: text('Quoted') }],
  },
  {
    name: 'codeBlock', version: 1, category: 'Text', attrs: { language: str }, rendered: true,
    inserter: { id: 'code', label: 'Code block', category: 'Text', keywords: 'code snippet programming syntax' },
    sampleContent: text('code'),
  },
  {
    name: 'bulletList', version: 1, category: 'Text', attrs: {}, rendered: true,
    inserter: { id: 'list', label: 'Bullet List', category: 'Text', keywords: 'bullets points' },
    sampleContent: [{ type: 'listItem', content: [{ type: 'paragraph', content: text('Item') }] }],
  },
  {
    name: 'orderedList', version: 1, category: 'Text', attrs: { start: { kind: 'number' } }, rendered: true,
    inserter: { id: 'numbered', label: 'Numbered List', category: 'Text', keywords: 'ordered steps 1 2 3' },
    sampleContent: [{ type: 'listItem', content: [{ type: 'paragraph', content: text('Item') }] }],
  },
  { name: 'listItem', version: 1, category: 'Structure', attrs: {}, rendered: false, sampleContent: [{ type: 'paragraph', content: text('Item') }] },
  { name: 'hardBreak', version: 1, category: 'Structure', attrs: {}, rendered: false },
  {
    name: 'horizontalRule', version: 1, category: 'Layout', attrs: {}, rendered: true,
    inserter: { id: 'divider', label: 'Divider line', category: 'Layout', keywords: 'separator horizontal rule hr' },
  },
  { name: 'text', version: 1, category: 'Structure', attrs: {}, rendered: false },
  {
    name: 'image', version: 1, category: 'Media', rendered: true,
    attrs: { src: url, alt: str, decorative: { kind: 'boolean' }, title: str },
    inserter: { id: 'image', label: 'Image', category: 'Media', keywords: 'photo picture upload' },
    sampleAttrs: { src: '/uploads/pic.webp', alt: 'A picture' },
  },
  {
    name: 'gallery', version: 1, category: 'Media', rendered: true,
    attrs: { images: { kind: 'array' } },
    inserter: { id: 'gallery', label: 'Gallery', category: 'Media', keywords: 'photos pictures grid album' },
    sampleAttrs: { images: [{ url: '/uploads/a.webp', alt: 'A' }] },
  },
  {
    name: 'hero', version: 2, category: 'Layout', rendered: true,
    attrs: { title: str, subtitle: str, ctaLabel: str, ctaUrl: url },
    inserter: { id: 'hero', label: 'Hero', category: 'Layout', keywords: 'banner headline cover' },
    sampleAttrs: { title: 'Welcome', subtitle: 'Sub', ctaLabel: 'Go', ctaUrl: '/' },
  },
  {
    name: 'callout', version: 2, category: 'Layout', rendered: true,
    attrs: { variant: { kind: 'string', values: ['info', 'warning', 'success'] }, title: str },
    inserter: { id: 'callout', label: 'Callout', category: 'Layout', keywords: 'note warning box' },
    sampleAttrs: { variant: 'info' }, sampleContent: text('Note'),
  },
  {
    name: 'columns', version: 1, category: 'Layout', rendered: true,
    attrs: { columns: { kind: 'number' }, items: { kind: 'array' } },
    inserter: { id: 'columns', label: 'Columns (2 or 3)', category: 'Layout', keywords: 'grid side by side' },
    sampleAttrs: { columns: 2, items: ['Left', 'Right'] },
  },
  {
    name: 'button', version: 2, category: 'Layout', rendered: true,
    attrs: { label: str, url, style: { kind: 'string', values: ['primary', 'secondary', 'outline'] } },
    inserter: { id: 'button', label: 'Button', category: 'Layout', keywords: 'link call to action cta' },
    sampleAttrs: { label: 'Go', url: '/', style: 'primary' },
  },
  {
    name: 'table', version: 1, category: 'Layout', attrs: {}, rendered: true,
    allowedChildren: ['tableRow'],
    inserter: { id: 'table', label: 'Table', category: 'Layout', keywords: 'rows columns grid data' },
    sampleContent: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: text('Cell') }] }] }],
  },
  { name: 'tableRow', version: 1, category: 'Structure', attrs: {}, rendered: false, allowedChildren: ['tableCell', 'tableHeader'], requiredParent: 'table', sampleContent: [{ type: 'tableCell', content: [{ type: 'paragraph', content: text('Cell') }] }] },
  { name: 'tableHeader', version: 1, category: 'Structure', attrs: { colspan: { kind: 'number' }, rowspan: { kind: 'number' }, colwidth: { kind: 'array' }, align: { kind: 'string', values: ['left', 'center', 'right'] } }, rendered: false, requiredParent: 'tableRow', sampleContent: [{ type: 'paragraph', content: text('Head') }] },
  { name: 'tableCell', version: 1, category: 'Structure', attrs: { colspan: { kind: 'number' }, rowspan: { kind: 'number' }, colwidth: { kind: 'array' }, align: { kind: 'string', values: ['left', 'center', 'right'] } }, rendered: false, requiredParent: 'tableRow', sampleContent: [{ type: 'paragraph', content: text('Cell') }] },
  {
    name: 'embed', version: 1, category: 'Interactive', rendered: true,
    attrs: { url, title: str },
    inserter: { id: 'embed', label: 'Embed (video / map)', category: 'Interactive', keywords: 'video map youtube vimeo' },
    sampleAttrs: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Video' },
  },
  {
    name: 'form', version: 1, category: 'Interactive', rendered: false,
    attrs: { formSlug: str },
    inserter: { id: 'form', label: 'Form', category: 'Interactive', keywords: 'contact signup fields' },
    sampleAttrs: { formSlug: 'contact-us' },
  },
  {
    name: 'design', version: 1, category: 'Layout', rendered: true,
    attrs: {
      id: { kind: 'string', maxLength: 40 },
      html: { kind: 'string', maxLength: 500_000 },
      css: { kind: 'string', maxLength: 200_000 },
      layout: { kind: 'string', values: ['full'] },
      project: { kind: 'object' },
    },
    sampleAttrs: { id: 'd1', html: '<p>Design</p>' },
  },
  {
    name: 'rawHtml', version: 1, category: 'Interactive', rendered: true,
    attrs: { html: str },
    sampleAttrs: { html: '<p>Plugin output</p>' },
  },
  {
    name: 'toc', version: 1, category: 'Layout', rendered: true,
    attrs: { title: { kind: 'string', maxLength: 100 }, maxLevel: { kind: 'number' } },
    inserter: { id: 'toc', label: 'Contents list', category: 'Layout', keywords: 'table of contents toc headings links' },
    sampleAttrs: { title: 'Contents', maxLevel: 3 },
  },
  {
    name: 'details', version: 1, category: 'Layout', rendered: true,
    attrs: { summary: { kind: 'string', maxLength: 300 }, open: { kind: 'boolean' } },
    inserter: { id: 'details', label: 'Show more (details)', category: 'Layout', keywords: 'accordion faq toggle collapse hidden summary' },
    sampleAttrs: { summary: 'Show more', open: false },
    sampleContent: [{ type: 'paragraph', content: text('Hidden part') }],
  },
  {
    name: 'beforeAfter', version: 1, category: 'Media', rendered: true,
    attrs: {
      beforeUrl: url, afterUrl: url,
      beforeLabel: { kind: 'string', maxLength: 200 },
      afterLabel: { kind: 'string', maxLength: 200 },
      alt: { kind: 'string', maxLength: 200 },
    },
    inserter: { id: 'beforeAfter', label: 'Before / after pictures', category: 'Media', keywords: 'compare comparison photos' },
    sampleAttrs: { beforeUrl: '/uploads/before.webp', afterUrl: '/uploads/after.webp', beforeLabel: 'Before', afterLabel: 'After', alt: 'The room' },
  },
  {
    name: 'video', version: 1, category: 'Media', rendered: true,
    attrs: { src: url, title: { kind: 'string', maxLength: 200 }, poster: url },
    inserter: { id: 'video', label: 'Video file', category: 'Media', keywords: 'movie clip mp4 player' },
    sampleAttrs: { src: '/uploads/clip.mp4', title: 'Demo' },
  },
  {
    name: 'audio', version: 1, category: 'Media', rendered: true,
    attrs: { src: url, title: { kind: 'string', maxLength: 200 } },
    inserter: { id: 'audio', label: 'Audio file', category: 'Media', keywords: 'sound music podcast mp3 player' },
    sampleAttrs: { src: '/uploads/song.mp3', title: 'Song' },
  },
  {
    // Inline marker inside a paragraph; numbering and the notes list happen at render time.
    name: 'footnote', version: 1, category: 'Text', rendered: false,
    attrs: { note: { kind: 'string', maxLength: 2000 } },
    inserter: { id: 'footnote', label: 'Footnote', category: 'Text', keywords: 'note reference citation endnote' },
    sampleAttrs: { note: 'Source' },
  },
];

export const BLOCK_TYPES: readonly string[] = BLOCK_REGISTRY.map((b) => b.name);

const BY_NAME = new Map(BLOCK_REGISTRY.map((b) => [b.name, b]));

export function getBlockDefinition(name: string): BlockDefinition | undefined {
  return BY_NAME.get(name);
}

/** Block types a writer can insert, in the order the slash menu and inserter show them. */
const INSERTABLE_ORDER = [
  'heading', 'bulletList', 'orderedList', 'blockquote', 'image', 'gallery', 'video', 'audio', 'beforeAfter',
  'hero', 'columns', 'button', 'callout', 'table', 'details', 'horizontalRule', 'toc',
  'embed', 'form', 'footnote', 'codeBlock',
] as const;

export interface InserterBlock extends BlockInserterEntry {
  blockType: (typeof INSERTABLE_ORDER)[number];
}

/** Slash-menu / inserter entries, built from the one block definition above. */
export const INSERTABLE_BLOCKS: readonly InserterBlock[] = INSERTABLE_ORDER.map((name) => {
  const def = BY_NAME.get(name)!;
  return { ...def.inserter!, blockType: def.name as InserterBlock['blockType'] };
});

/**
 * Brings stored attrs from an older block version to the current shape.
 * Current attrs pass through unchanged; unknown blocks are returned as-is.
 * Legacy names come from early imports/themes (hero heading/text/button*,
 * callout kind, button text/href/variant).
 */
export function migrateBlockAttrs(
  type: string,
  attrs: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(attrs ?? {}) };
  const rename = (from: string, to: string) => {
    if (out[to] === undefined && out[from] !== undefined) out[to] = out[from];
    delete out[from];
  };
  if (type === 'hero') {
    rename('heading', 'title');
    rename('text', 'subtitle');
    rename('buttonText', 'ctaLabel');
    rename('buttonUrl', 'ctaUrl');
  } else if (type === 'callout') {
    if (out.variant === undefined && typeof out.kind === 'string') {
      out.variant = out.kind === 'warn' ? 'warning' : out.kind === 'ok' ? 'success' : 'info';
    }
    delete out.kind;
  } else if (type === 'button') {
    rename('text', 'label');
    rename('href', 'url');
    if (out.style === undefined && typeof out.variant === 'string') {
      out.style = out.variant === 'ghost' ? 'outline' : out.variant === 'secondary' ? 'secondary' : 'primary';
    }
    delete out.variant;
  }
  return out;
}

/** Applies migrateBlockAttrs through a whole block tree (imports, theme data). */
export function migrateBlocks<T extends { type: string; attrs?: Record<string, unknown> | null; content?: T[] }>(blocks: T[]): T[] {
  return blocks.map((block) => ({
    ...block,
    ...(block.attrs ? { attrs: migrateBlockAttrs(block.type, block.attrs) } : {}),
    ...(Array.isArray(block.content) ? { content: migrateBlocks(block.content) } : {}),
  }));
}
