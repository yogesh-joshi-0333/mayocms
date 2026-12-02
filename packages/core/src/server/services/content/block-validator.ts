import { sanitizeHref } from './tiptap-html.js';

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
  'columns',
  'button',
  'rawHtml',
  'text',
]);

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

type Result = { valid: true } | { valid: false; message: string };

export function validateContentBlocks(blocks: unknown[]): Result {
  return validateLevel(blocks, 1, { nodes: 0 });
}

function validateLevel(blocks: unknown[], depth: number, seen: { nodes: number }): Result {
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

    if (node.type === 'heading' && !isUnset(attrs?.level)) {
      if (typeof attrs.level !== 'number' || !Number.isInteger(attrs.level) || attrs.level < 1 || attrs.level > 6) {
        return { valid: false, message: 'Heading level must be an integer between 1 and 6.' };
      }
    }

    if (node.type === 'image') {
      if (!isOptionalString(attrs?.src) || !isOptionalString(attrs?.alt)) {
        return { valid: false, message: 'Image block src and alt must be strings.' };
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
        attrs.images.some((img) => !isRecord(img) || typeof img.url !== 'string' || !isOptionalString(img.alt))
      ) {
        return { valid: false, message: 'Gallery images must be an array of { url: string, alt?: string }.' };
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

    if (!isUnset(node.content)) {
      if (!Array.isArray(node.content)) {
        return { valid: false, message: `Block '${node.type}' content must be an array.` };
      }
      const childResult = validateLevel(node.content, depth + 1, seen);
      if (!childResult.valid) return childResult;
    }
  }
  return { valid: true };
}
