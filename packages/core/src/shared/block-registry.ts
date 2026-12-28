/**
 * @module shared/block-registry.ts
 * @description The one definition of every core content block.
 *
 * The editor inserter (slash menu), the custom TipTap nodes' attribute defaults, the server
 * validator (`services/content/block-validator.ts`) and the HTML renderer dispatch
 * (`services/content/tiptap-html.ts`) all read this list, so adding a core block starts here:
 * one entry, plus its renderer and (for a custom node) its editor node. The contract test in
 * `tests/unit/block-registry.test.ts` fails when a registry block is missing from the inserter
 * declarations, the validator, the renderer or the editor schema.
 *
 * Plugin blocks are deliberately NOT in this registry. A plugin block is a settings form that
 * inserts one of the plugin's shortcodes as its own paragraph (see `admin/editor/plugin-blocks.ts`
 * and docs/extension-api.md); on the public site the shortcode expands to a server-made `rawHtml`
 * block (a core block below, always sanitised with the plugin allowlist) or a `pluginForm` block.
 * `pluginForm` and `serverHtml` are internal renderer blocks: the server creates them while
 * rendering, they are never stored, and the validator rejects them in stored JSON so a post can
 * never claim server-made HTML.
 *
 * Versions: `version` is the current stored shape of a block. A block with no `attrs.version`
 * (or `null`, which TipTap writes for unset attributes) is version 1. When a shape changes,
 * bump `version` and add a `migrations` step keyed by the version it upgrades from;
 * `migrateBlock`/`migrateBlocks` apply the steps in order. The validator accepts versions up to
 * the current one and rejects newer ones, so a post written by a newer Mayo fails with a clear
 * path instead of being silently mangled.
 */

export type BlockAttrKind =
  | 'string'
  | 'url'
  | 'enum'
  | 'int'
  | 'intEnum'
  | 'stringArray'
  | 'imageArray'
  | 'intArray'
  | 'object';

export interface BlockAttrSchema {
  kind: BlockAttrKind;
  /** Must be present (not null/undefined) for the block to validate. */
  required?: boolean;
  /** Editor default for custom TipTap nodes; also documents the unset value. */
  default?: unknown;
  /** Allowed values for `enum` / `intEnum`. */
  values?: readonly (string | number)[];
  /** Inclusive bounds for `int`, and for each entry of `intArray`. */
  min?: number;
  max?: number;
  /** Longest allowed string (`string`/`url`), or longest JSON form (`object`). */
  maxLength?: number;
  /** Most entries allowed (`stringArray` / `imageArray` / `intArray`). */
  maxItems?: number;
  /** A `string` value must match this pattern. */
  pattern?: RegExp;
  /**
   * A `url` value must be an http(s)/mailto/tel URL, a site path or `#` — anything the renderer
   * would replace with `#` is rejected. Left off where existing posts may already hold a value
   * the renderer neutralises instead (hero `ctaUrl`); never turn this off for a new attribute.
   */
  safeUrl?: boolean;
}

export interface BlockSupports {
  /**
   * Where the editor node comes from: a Mayo custom node, StarterKit, the image extension,
   * TableKit, or `none` for blocks the editor cannot show (kept unchanged as an unknown block).
   */
  editor: 'custom' | 'starter' | 'image' | 'table' | 'none';
  /** Slash-menu / inserter entry. `id` is the menu command, which may differ from the block name. */
  inserter?: { id: string; label: string };
  /**
   * The block renders standalone through `renderLayoutBlockHtml` (the layout blocks themes and
   * the theme API ask for one at a time), not only inside a whole post.
   */
  layoutRenderer?: boolean;
}

export interface BlockDefinition {
  name: string;
  /** Current stored shape version; see the module note. */
  version: number;
  category: 'text' | 'media' | 'layout' | 'embed' | 'table' | 'advanced';
  label: string;
  attrs: Record<string, BlockAttrSchema>;
  /**
   * Block types allowed inside this one (empty for leaf/atom blocks). The validator enforces
   * this only where `enforceChildren` is set — the table structure, as before — because other
   * nesting is already constrained by the editor schema and rejecting more shapes would break
   * posts that validate today. The list still documents the intended content model.
   */
  allowedChildren: readonly string[];
  enforceChildren?: boolean;
  /** This block may only appear directly inside the named parent (table rows and cells). */
  requiredParent?: string;
  /**
   * Unknown attributes are rejected. Only the table blocks are this strict today; other blocks
   * keep tolerating extra attributes (TipTap writes some, e.g. image `title`/`width`/`height`)
   * and the renderer ignores them.
   */
  strictAttrs?: boolean;
  supports: BlockSupports;
  /** Upgrade steps keyed by the version they upgrade FROM; each returns the next version's attrs. */
  migrations?: Record<number, (attrs: Record<string, unknown>) => Record<string, unknown>>;
}

const INLINE = ['text', 'hardBreak'] as const;
const BLOCK_CONTENT = [
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'horizontalRule',
  'image',
  'hero',
  'callout',
  'gallery',
  'form',
  'columns',
  'button',
  'table',
] as const;

/**
 * Every core block, in inserter order first (the slash menu is generated in this order),
 * then the blocks that are not inserted from the menu.
 */
export const CORE_BLOCKS: readonly BlockDefinition[] = [
  {
    name: 'heading',
    version: 1,
    category: 'text',
    label: 'Heading',
    attrs: { level: { kind: 'int', min: 1, max: 6, default: 2 } },
    allowedChildren: INLINE,
    supports: { editor: 'starter', inserter: { id: 'heading', label: 'Heading' } },
  },
  {
    name: 'bulletList',
    version: 1,
    category: 'text',
    label: 'Bullet List',
    attrs: {},
    allowedChildren: ['listItem'],
    supports: { editor: 'starter', inserter: { id: 'list', label: 'Bullet List' } },
  },
  {
    name: 'blockquote',
    version: 1,
    category: 'text',
    label: 'Quote',
    attrs: {},
    allowedChildren: BLOCK_CONTENT,
    supports: { editor: 'starter', inserter: { id: 'quote', label: 'Quote' } },
  },
  {
    name: 'image',
    version: 1,
    category: 'media',
    label: 'Image',
    attrs: {
      src: { kind: 'url', safeUrl: true, default: null },
      alt: { kind: 'string', default: null },
    },
    allowedChildren: [],
    supports: { editor: 'image', inserter: { id: 'image', label: 'Image' }, layoutRenderer: true },
  },
  {
    name: 'hero',
    // v2 makes the version explicit and drops null optionals TipTap wrote for unset values.
    // A v1 hero (no version) renders exactly the same; migrateBlock upgrades it in place shape.
    version: 2,
    category: 'layout',
    label: 'Hero',
    attrs: {
      title: { kind: 'string', default: 'Hero Headline' },
      subtitle: { kind: 'string', default: 'Supporting subtitle text goes here.' },
      ctaLabel: { kind: 'string', default: 'Get Started' },
      // Not safeUrl: existing heroes may hold a value the renderer turns into '#'; rejecting
      // them on the next save would strand those posts. The renderer still neutralises it.
      ctaUrl: { kind: 'url', default: '#' },
      version: { kind: 'int', min: 1, max: 2, default: null },
    },
    allowedChildren: [],
    supports: { editor: 'custom', inserter: { id: 'hero', label: 'Hero' }, layoutRenderer: true },
    migrations: {
      1: (attrs) => {
        const next: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(attrs)) {
          if (value !== null && value !== undefined) next[key] = value;
        }
        next.version = 2;
        return next;
      },
    },
  },
  {
    name: 'callout',
    version: 1,
    category: 'layout',
    label: 'Callout',
    // `variant` stays a free string for validation (the renderer allowlists info/warning/success),
    // as before the registry.
    attrs: {
      variant: { kind: 'string', default: 'info' },
      title: { kind: 'string', default: 'Note' },
    },
    allowedChildren: INLINE,
    supports: { editor: 'custom', inserter: { id: 'callout', label: 'Callout' }, layoutRenderer: true },
  },
  {
    name: 'gallery',
    version: 1,
    category: 'media',
    label: 'Gallery',
    attrs: { images: { kind: 'imageArray', default: [] } },
    allowedChildren: [],
    supports: { editor: 'custom', inserter: { id: 'gallery', label: 'Gallery' }, layoutRenderer: true },
  },
  {
    name: 'form',
    version: 1,
    category: 'embed',
    label: 'Form',
    attrs: { formSlug: { kind: 'string', default: '' } },
    allowedChildren: [],
    supports: { editor: 'custom', inserter: { id: 'form', label: 'Form' } },
  },
  {
    name: 'columns',
    version: 1,
    category: 'layout',
    label: 'Columns',
    attrs: {
      columns: { kind: 'intEnum', values: [2, 3], default: 2 },
      items: { kind: 'stringArray', maxItems: 3, default: ['Column 1', 'Column 2'] },
    },
    allowedChildren: [],
    supports: {
      editor: 'custom',
      inserter: { id: 'columns', label: 'Columns (2 or 3)' },
      layoutRenderer: true,
    },
  },
  {
    name: 'button',
    version: 1,
    category: 'layout',
    label: 'Button',
    attrs: {
      label: { kind: 'string', default: 'Learn More' },
      url: { kind: 'url', safeUrl: true, default: '#' },
      style: { kind: 'enum', values: ['primary', 'secondary', 'outline'], default: 'primary' },
    },
    allowedChildren: [],
    supports: { editor: 'custom', inserter: { id: 'button', label: 'Button' }, layoutRenderer: true },
  },
  {
    name: 'table',
    version: 1,
    category: 'table',
    label: 'Table',
    attrs: {},
    allowedChildren: ['tableRow'],
    enforceChildren: true,
    strictAttrs: true,
    supports: { editor: 'table', inserter: { id: 'table', label: 'Table' } },
  },
  // Not in the inserter: written by typing, by other blocks, by importers or by the server.
  {
    name: 'paragraph',
    version: 1,
    category: 'text',
    label: 'Paragraph',
    attrs: {},
    allowedChildren: INLINE,
    supports: { editor: 'starter' },
  },
  {
    name: 'orderedList',
    version: 1,
    category: 'text',
    label: 'Numbered List',
    attrs: {},
    allowedChildren: ['listItem'],
    supports: { editor: 'starter' },
  },
  {
    name: 'listItem',
    version: 1,
    category: 'text',
    label: 'List Item',
    attrs: {},
    allowedChildren: BLOCK_CONTENT,
    supports: { editor: 'starter' },
  },
  {
    name: 'codeBlock',
    version: 1,
    category: 'text',
    label: 'Code Block',
    // StarterKit writes `language`; it is not validated and the renderer ignores it, as before.
    attrs: { language: { kind: 'string', default: null } },
    allowedChildren: ['text'],
    supports: { editor: 'starter', layoutRenderer: true },
  },
  {
    name: 'hardBreak',
    version: 1,
    category: 'text',
    label: 'Line Break',
    attrs: {},
    allowedChildren: [],
    supports: { editor: 'starter' },
  },
  {
    name: 'horizontalRule',
    version: 1,
    category: 'layout',
    label: 'Divider',
    attrs: {},
    allowedChildren: [],
    supports: { editor: 'starter', layoutRenderer: true },
  },
  {
    name: 'text',
    version: 1,
    category: 'text',
    label: 'Text',
    attrs: {},
    allowedChildren: [],
    supports: { editor: 'starter' },
  },
  {
    name: 'rawHtml',
    version: 1,
    category: 'advanced',
    label: 'Plugin HTML',
    // Server-made from plugin shortcode / the_content output; always sanitised on render with
    // the plugin allowlist. The editor cannot show it and keeps it unchanged (unknown block).
    attrs: {
      html: { kind: 'string', default: '' },
      shortcode: { kind: 'string', default: null },
    },
    allowedChildren: [],
    supports: { editor: 'none' },
  },
  {
    name: 'design',
    version: 1,
    category: 'advanced',
    label: 'Visual Design',
    // Visual-editor design; cleaned again on output (design-sanitizer.ts). Here only shape/size.
    attrs: {
      id: { kind: 'string', required: true, pattern: /^[A-Za-z0-9_-]{1,40}$/, default: '' },
      html: { kind: 'string', required: true, maxLength: 500_000, default: '' },
      css: { kind: 'string', maxLength: 200_000, default: '' },
      project: { kind: 'object', maxLength: 2_000_000, default: null },
      layout: { kind: 'enum', values: ['full'], default: null },
    },
    allowedChildren: [],
    supports: { editor: 'custom' },
  },
  {
    name: 'tableRow',
    version: 1,
    category: 'table',
    label: 'Table Row',
    attrs: {},
    allowedChildren: ['tableCell', 'tableHeader'],
    enforceChildren: true,
    requiredParent: 'table',
    strictAttrs: true,
    supports: { editor: 'table' },
  },
  {
    name: 'tableHeader',
    version: 1,
    category: 'table',
    label: 'Table Header Cell',
    attrs: {
      colspan: { kind: 'int', min: 1, max: 20, default: 1 },
      rowspan: { kind: 'int', min: 1, max: 20, default: 1 },
      colwidth: { kind: 'intArray', min: 1, max: 5000, maxItems: 20, default: null },
      align: { kind: 'enum', values: ['left', 'center', 'right'], default: null },
    },
    allowedChildren: BLOCK_CONTENT,
    requiredParent: 'tableRow',
    strictAttrs: true,
    supports: { editor: 'table' },
  },
  {
    name: 'tableCell',
    version: 1,
    category: 'table',
    label: 'Table Cell',
    attrs: {
      colspan: { kind: 'int', min: 1, max: 20, default: 1 },
      rowspan: { kind: 'int', min: 1, max: 20, default: 1 },
      colwidth: { kind: 'intArray', min: 1, max: 5000, maxItems: 20, default: null },
      align: { kind: 'enum', values: ['left', 'center', 'right'], default: null },
    },
    allowedChildren: BLOCK_CONTENT,
    requiredParent: 'tableRow',
    strictAttrs: true,
    supports: { editor: 'table' },
  },
];

const BY_NAME = new Map(CORE_BLOCKS.map((b) => [b.name, b]));

export const CORE_BLOCK_NAMES: ReadonlySet<string> = new Set(BY_NAME.keys());

export function getBlockDefinition(name: string): BlockDefinition | undefined {
  return BY_NAME.get(name);
}

export function isCoreBlock(name: string): boolean {
  return BY_NAME.has(name);
}

/** Renderer-only blocks the server creates while rendering; never stored, never validated in. */
export const INTERNAL_RENDERER_BLOCKS: readonly string[] = ['pluginForm', 'serverHtml'];

/** The editor slash menu / inserter, generated from the registry in registry order. */
export const SLASH_MENU_ITEMS: readonly { id: string; label: string; block: string }[] = CORE_BLOCKS.flatMap(
  (b) => (b.supports.inserter ? [{ id: b.supports.inserter.id, label: b.supports.inserter.label, block: b.name }] : []),
);

/** Attribute defaults for a block's editor node, fresh copies for arrays/objects. */
export function blockAttrDefaults(name: string): Record<string, unknown> {
  const def = BY_NAME.get(name);
  const out: Record<string, unknown> = {};
  if (!def) return out;
  for (const [attr, schema] of Object.entries(def.attrs)) {
    if (!('default' in schema)) continue;
    out[attr] =
      schema.default !== null && typeof schema.default === 'object'
        ? (JSON.parse(JSON.stringify(schema.default)) as unknown)
        : schema.default;
  }
  return out;
}

type BlockLike = { type?: unknown; attrs?: unknown; content?: unknown };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The stored version of a block: `attrs.version`, or 1 when unset (everything written before versions). */
export function blockVersion(block: BlockLike): number {
  const version = isRecord(block.attrs) ? block.attrs.version : undefined;
  return typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : 1;
}

/**
 * Upgrades one block to its registry version, applying each migration step in order.
 * Returns a new block; the input is not mutated. Unknown blocks (including plugin and
 * future blocks) and blocks already at or past the current version are returned unchanged,
 * so migration can never lose data it does not understand.
 */
export function migrateBlock<T>(block: T): T {
  if (!isRecord(block) || typeof block.type !== 'string') return block;
  const def = BY_NAME.get(block.type);
  if (!def || !def.migrations) return block;
  let version = blockVersion(block);
  if (version >= def.version) return block;
  let attrs: Record<string, unknown> = isRecord(block.attrs) ? { ...block.attrs } : {};
  while (version < def.version) {
    const step = def.migrations[version];
    if (!step) return block; // a missing step must not half-migrate a stored post
    attrs = step(attrs);
    version += 1;
  }
  return { ...block, attrs };
}

/** `migrateBlock` over a whole post, recursing into `content`. Unknown blocks pass through. */
export function migrateBlocks<T>(blocks: T[]): T[] {
  return blocks.map((block) => {
    const migrated = migrateBlock(block);
    if (isRecord(migrated) && Array.isArray(migrated.content)) {
      return { ...migrated, content: migrateBlocks(migrated.content) } as T;
    }
    return migrated;
  });
}
