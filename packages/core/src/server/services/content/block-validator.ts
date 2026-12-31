import { checkJsonSize, MAX_JSON_DEPTH } from '../shared/json-size.js';
import { CODE_LANGUAGES, sanitizeHref } from './tiptap-html.js';
import { normalizeEmbedUrl } from './embeds.js';
import { BLOCK_REGISTRY, BLOCK_TYPES, getBlockDefinition } from '../../../shared/block-registry.js';

export { checkJsonSize, MAX_JSON_DEPTH, type JsonSizeCheck } from '../shared/json-size.js';

const MAX_DEPTH = 32;
const MAX_NODES = 5000;

const ALLOWED_BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'listItem',
  'hardBreak',
  'horizontalRule',
  'image',
  'hero',
  'callout',
  'gallery',
  'form',
  'embed',
  'columns',
  'button',
  'rawHtml',
  'design',
  'text',
  'table',
  'tableRow',
  'tableHeader',
  'tableCell',
  'footnote',
  'toc',
  'details',
  'beforeAfter',
  'video',
  'audio',
]);

// Table nodes may only appear in this structure (TipTap's table schema); anything else is rejected.
const TABLE_CHILDREN: Record<string, ReadonlySet<string>> = Object.fromEntries(
  BLOCK_REGISTRY.filter((b) => b.allowedChildren).map((b) => [b.name, new Set(b.allowedChildren)]),
);
const TABLE_PARENT: Record<string, string> = Object.fromEntries(
  BLOCK_REGISTRY.filter((b) => b.requiredParent).map((b) => [b.name, b.requiredParent!]),
);
// The attributes TipTap's TableCell/TableHeader write (align is unused by the renderer for now).
const CELL_ATTRS = new Set(['colspan', 'rowspan', 'colwidth', 'align']);
const MAX_SPAN = 20;
const MAX_COLWIDTH = 5000;

function isSmallInt(v: unknown, max: number): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;
}

function tableAttrsError(type: string, attrs: Record<string, unknown> | null | undefined): string | null {
  const keys = isUnset(attrs) ? [] : Object.keys(attrs);
  if (type === 'table' || type === 'tableRow') {
    return keys.length > 0 ? `Block '${type}' takes no attributes.` : null;
  }
  // tableCell / tableHeader
  if (keys.some((k) => !CELL_ATTRS.has(k))) {
    return `Block '${type}' only accepts colspan, rowspan, colwidth and align.`;
  }
  if (!isUnset(attrs?.align) && attrs.align !== 'left' && attrs.align !== 'center' && attrs.align !== 'right') {
    return 'Table cell align must be left, center or right.';
  }
  if (!isUnset(attrs?.colspan) && !isSmallInt(attrs.colspan, MAX_SPAN)) {
    return `Table cell colspan must be an integer between 1 and ${MAX_SPAN}.`;
  }
  if (!isUnset(attrs?.rowspan) && !isSmallInt(attrs.rowspan, MAX_SPAN)) {
    return `Table cell rowspan must be an integer between 1 and ${MAX_SPAN}.`;
  }
  if (
    !isUnset(attrs?.colwidth) &&
    (!Array.isArray(attrs.colwidth) ||
      attrs.colwidth.length > MAX_SPAN ||
      attrs.colwidth.some((w) => !isSmallInt(w, MAX_COLWIDTH)))
  ) {
    return 'Table cell colwidth must be null or an array of positive integers.';
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// TipTap stores unset optional attributes as null, so null counts as "not set".
function isUnset(v: unknown): v is null | undefined {
  return v === undefined || v === null;
}

function isOptionalString(v: unknown): boolean {
  return isUnset(v) || typeof v === 'string';
}

// Same rule the renderer applies: anything it would turn into '#' is rejected.
function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  return !trimmed || trimmed === '#' || sanitizeHref(trimmed) !== '#';
}

type Result = { valid: true } | { valid: false; message: string; tooLarge?: true };

/** Serialized size cap for one post's blocks (bytes). */
export const MAX_BLOCKS_BYTES = 1_500_000;

export function validateContentBlocks(blocks: unknown[]): Result {
  const size = checkJsonSize(blocks, { maxBytes: MAX_BLOCKS_BYTES });
  if (!size.ok) {
    if (size.reason === 'too-large') {
      return { valid: false, message: `Content is larger than ${MAX_BLOCKS_BYTES} bytes.`, tooLarge: true };
    }
    if (size.reason === 'too-deep') {
      return { valid: false, message: `Content is nested more than ${MAX_JSON_DEPTH} levels deep.` };
    }
    return { valid: false, message: 'Content must be plain JSON data without circular references.' };
  }
  return validateLevel(blocks, 1, { nodes: 0 }, null);
}

/** Generic registry attribute check: declared attrs must have the declared kind/enum/length. */
function registryAttrsError(type: string, attrs: Record<string, unknown> | null | undefined): string | null {
  const def = getBlockDefinition(type);
  if (!def || isUnset(attrs)) return null;
  for (const [name, spec] of Object.entries(def.attrs)) {
    const value = attrs[name];
    if (isUnset(value)) continue;
    if (spec.kind === 'string' || spec.kind === 'url') {
      if (typeof value !== 'string') return `Block '${type}' attribute "${name}" must be a string.`;
      if (spec.values && !spec.values.includes(value)) {
        return `Block '${type}' attribute "${name}" must be one of: ${spec.values.join(', ')}.`;
      }
      if (spec.maxLength !== undefined && value.length > spec.maxLength) {
        return `Block '${type}' attribute "${name}" must be at most ${spec.maxLength} characters.`;
      }
      if (spec.kind === 'url' && !isSafeUrl(value)) {
        return `Block '${type}' attribute "${name}" must be a safe URL.`;
      }
    } else if (spec.kind === 'boolean' && typeof value !== 'boolean') {
      return `Block '${type}' attribute "${name}" must be true or false.`;
    } else if (spec.kind === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      return `Block '${type}' attribute "${name}" must be a number.`;
    } else if (spec.kind === 'array' && !Array.isArray(value)) {
      return `Block '${type}' attribute "${name}" must be an array.`;
    } else if (spec.kind === 'object' && !isRecord(value)) {
      return `Block '${type}' attribute "${name}" must be an object.`;
    }
  }
  return null;
}

function validateLevel(blocks: unknown[], depth: number, seen: { nodes: number }, parent: string | null): Result {
  if (depth > MAX_DEPTH) {
    return { valid: false, message: `Content is nested more than ${MAX_DEPTH} levels deep.` };
  }
  for (let i = 0; i < blocks.length; i++) {
    if (++seen.nodes > MAX_NODES) {
      return { valid: false, message: `Content has more than ${MAX_NODES} nodes.` };
    }
    const node = blocks[i];
    if (!isRecord(node) || typeof node.type !== 'string') {
      return { valid: false, message: `Block at index ${i} must have a string "type".` };
    }
    if (!ALLOWED_BLOCK_TYPES.has(node.type)) {
      return { valid: false, message: `Unknown block type '${node.type}'.` };
    }

    const attrs = node.attrs;
    if (!isUnset(attrs) && !isRecord(attrs)) {
      return { valid: false, message: `Block '${node.type}' attrs must be an object.` };
    }

    const registryError = registryAttrsError(node.type, attrs);
    if (registryError) return { valid: false, message: registryError };

    const allowedChildren = parent ? TABLE_CHILDREN[parent] : undefined;
    if (allowedChildren && !allowedChildren.has(node.type)) {
      return { valid: false, message: `Block '${parent}' cannot contain '${node.type}'.` };
    }
    const requiredParent = TABLE_PARENT[node.type];
    if (requiredParent && parent !== requiredParent) {
      return { valid: false, message: `Block '${node.type}' must be inside '${requiredParent}'.` };
    }
    if (node.type in TABLE_PARENT || node.type === 'table') {
      const error = tableAttrsError(node.type, attrs);
      if (error) return { valid: false, message: error };
      if ((node.type === 'tableCell' || node.type === 'tableHeader') && Array.isArray(node.content)) {
        if (node.content.some((child) => isRecord(child) && child.type === 'text')) {
          return { valid: false, message: 'Table cell content must be blocks (for example paragraphs), not bare text.' };
        }
      }
      if (node.type === 'table' && (!Array.isArray(node.content) || node.content.length === 0)) {
        return { valid: false, message: "Block 'table' must contain at least one 'tableRow'." };
      }
    }

    if (node.type === 'heading' && !isUnset(attrs?.level)) {
      if (typeof attrs.level !== 'number' || !Number.isInteger(attrs.level) || attrs.level < 1 || attrs.level > 6) {
        return { valid: false, message: 'Heading level must be an integer between 1 and 6.' };
      }
    }

    if (node.type === 'image') {
      if (!isOptionalString(attrs?.src) || !isOptionalString(attrs?.alt)) {
        return { valid: false, message: 'Image block src and alt must be strings.' };
      }
      if (!isUnset(attrs?.decorative) && typeof attrs.decorative !== 'boolean') {
        return { valid: false, message: 'Image block decorative must be true or false.' };
      }
      if (typeof attrs?.src === 'string' && !isSafeUrl(attrs.src)) {
        return { valid: false, message: 'Image block src must be an http(s) URL or a site path.' };
      }
    }

    if (node.type === 'hero') {
      if (
        !isOptionalString(attrs?.title) ||
        !isOptionalString(attrs?.subtitle) ||
        !isOptionalString(attrs?.ctaLabel) ||
        !isOptionalString(attrs?.ctaUrl)
      ) {
        return { valid: false, message: 'Hero block attributes must be strings.' };
      }
    }

    if (node.type === 'callout') {
      if (!isOptionalString(attrs?.variant) || !isOptionalString(attrs?.title)) {
        return { valid: false, message: 'Callout block variant and title must be strings.' };
      }
    }

    if (node.type === 'gallery' && !isUnset(attrs?.images)) {
      if (
        !Array.isArray(attrs.images) ||
        attrs.images.some(
          (img) =>
            !isRecord(img) ||
            typeof img.url !== 'string' ||
            !isSafeUrl(img.url) ||
            !isOptionalString(img.alt) ||
            (!isUnset(img.decorative) && typeof img.decorative !== 'boolean'),
        )
      ) {
        return { valid: false, message: 'Gallery images must be an array of { url: string, alt?: string, decorative?: boolean }.' };
      }
    }

    if (node.type === 'embed') {
      if (!isOptionalString(attrs?.title) || typeof attrs?.url !== 'string' || !normalizeEmbedUrl(attrs.url)) {
        return { valid: false, message: 'Embed block needs a YouTube, Vimeo, Spotify, Google Maps or OpenStreetMap https URL.' };
      }
    }

    if (node.type === 'codeBlock' && !isUnset(attrs?.language)) {
      if (typeof attrs.language !== 'string' || !/^[A-Za-z0-9+#-]{1,20}$/.test(attrs.language)) {
        return { valid: false, message: 'Code block "language" must be a short language name.' };
      }
    }

    if (node.type === 'toc') {
      if (!isOptionalString(attrs?.title) || (typeof attrs?.title === 'string' && attrs.title.length > 100)) {
        return { valid: false, message: 'Contents block "title" must be a string of at most 100 characters.' };
      }
      if (!isUnset(attrs?.maxLevel) && attrs.maxLevel !== 2 && attrs.maxLevel !== 3 && attrs.maxLevel !== 4) {
        return { valid: false, message: 'Contents block "maxLevel" must be 2, 3 or 4.' };
      }
    }

    if (node.type === 'details') {
      if (typeof attrs?.summary !== 'string' || !attrs.summary.trim() || attrs.summary.length > 300) {
        return { valid: false, message: 'Details block needs a "summary" of at most 300 characters.' };
      }
      if (!isUnset(attrs.open) && typeof attrs.open !== 'boolean') {
        return { valid: false, message: 'Details block "open" must be true or false.' };
      }
    }

    if (node.type === 'beforeAfter') {
      for (const key of ['beforeUrl', 'afterUrl'] as const) {
        if (typeof attrs?.[key] !== 'string' || !attrs[key] || !isSafeUrl(attrs[key])) {
          return { valid: false, message: `Before/after block "${key}" must be an http(s) URL or a site path.` };
        }
      }
      for (const key of ['beforeLabel', 'afterLabel', 'alt'] as const) {
        if (!isOptionalString(attrs?.[key]) || (typeof attrs?.[key] === 'string' && attrs[key].length > 200)) {
          return { valid: false, message: `Before/after block "${key}" must be a string of at most 200 characters.` };
        }
      }
    }

    if (node.type === 'video' || node.type === 'audio') {
      if (typeof attrs?.src !== 'string' || !attrs.src || !isSafeUrl(attrs.src)) {
        return { valid: false, message: `${node.type === 'video' ? 'Video' : 'Audio'} block "src" must be an http(s) URL or a site path.` };
      }
      if (!isOptionalString(attrs.title) || (typeof attrs.title === 'string' && attrs.title.length > 200)) {
        return { valid: false, message: 'Media block "title" must be a string of at most 200 characters.' };
      }
      if (node.type === 'video' && !isUnset(attrs.poster) && (typeof attrs.poster !== 'string' || !isSafeUrl(attrs.poster))) {
        return { valid: false, message: 'Video block "poster" must be an http(s) URL or a site path.' };
      }
    }

    if (node.type === 'form' && !isOptionalString(attrs?.formSlug)) {
      return { valid: false, message: 'Form block formSlug must be a string.' };
    }

    if (node.type === 'columns') {
      if (!isUnset(attrs?.columns) && attrs.columns !== 2 && attrs.columns !== 3) {
        return { valid: false, message: 'Columns block "columns" must be 2 or 3.' };
      }
      if (
        !isUnset(attrs?.items) &&
        (!Array.isArray(attrs.items) || attrs.items.length > 3 || attrs.items.some((x) => typeof x !== 'string'))
      ) {
        return { valid: false, message: 'Columns block "items" must be an array of up to 3 strings.' };
      }
    }

    if (node.type === 'design') {
      // Visual editor design: cleaned again on output (design-sanitizer.ts); here only shape and size.
      if (typeof attrs?.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(attrs.id)) {
        return { valid: false, message: 'Design block "id" must be 1-40 letters, digits, - or _.' };
      }
      if (typeof attrs.html !== 'string' || attrs.html.length > 500_000) {
        return { valid: false, message: 'Design block "html" must be a string of at most 500,000 characters.' };
      }
      if (!isUnset(attrs.css) && (typeof attrs.css !== 'string' || attrs.css.length > 200_000)) {
        return { valid: false, message: 'Design block "css" must be a string of at most 200,000 characters.' };
      }
      if (!isUnset(attrs.layout) && attrs.layout !== 'full') {
        return { valid: false, message: 'Design block "layout" must be "full" or unset.' };
      }
      if (!isUnset(attrs.project) && (!isRecord(attrs.project) || !checkJsonSize(attrs.project, { maxChars: 2_000_000 }).ok)) {
        return { valid: false, message: 'Design block "project" must be an object of at most 2 MB and not nested too deeply.' };
      }
    }

    if (node.type === 'button') {
      if (!isOptionalString(attrs?.label)) {
        return { valid: false, message: 'Button block "label" must be a string.' };
      }
      if (!isUnset(attrs?.url) && (typeof attrs.url !== 'string' || !isSafeUrl(attrs.url))) {
        return { valid: false, message: 'Button block "url" must be a safe URL string.' };
      }
      if (
        !isUnset(attrs?.style) &&
        attrs.style !== 'primary' &&
        attrs.style !== 'secondary' &&
        attrs.style !== 'outline'
      ) {
        return { valid: false, message: 'Button block "style" must be primary, secondary, or outline.' };
      }
    }

    if (node.type === 'footnote') {
      const keys = isUnset(attrs) ? [] : Object.keys(attrs);
      if (keys.some((k) => k !== 'note') || typeof attrs?.note !== 'string' || attrs.note.length > 2000) {
        return { valid: false, message: 'Footnote block needs a "note" string of at most 2,000 characters and no other attributes.' };
      }
      if (!isUnset(node.content) && (!Array.isArray(node.content) || node.content.length > 0)) {
        return { valid: false, message: 'Footnote block takes no content; the note text is its attribute.' };
      }
    }

    if (node.type === 'codeBlock' && !isUnset(attrs?.language)) {
      if (typeof attrs.language !== 'string' || !CODE_LANGUAGES.has(attrs.language)) {
        return { valid: false, message: 'Code block language must be one of the supported languages, or unset for plain code.' };
      }
    }

    if (!isUnset(node.content)) {
      if (!Array.isArray(node.content)) {
        return { valid: false, message: `Block '${node.type}' content must be an array.` };
      }
      const childResult = validateLevel(node.content, depth + 1, seen, node.type);
      if (!childResult.valid) return childResult;
    }
  }
  return { valid: true };
}
