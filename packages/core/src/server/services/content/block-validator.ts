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

function isOptionalString(v: unknown): boolean {
  return v === undefined || typeof v === 'string';
}

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed.startsWith('javascript:') || trimmed.startsWith('data:') || trimmed.startsWith('vbscript:')) {
    return false;
  }
  return true;
}

export function validateContentBlocks(
  blocks: unknown[]
): { valid: true } | { valid: false; message: string } {
  for (let i = 0; i < blocks.length; i++) {
    const node = blocks[i];
    if (!isRecord(node) || typeof node.type !== 'string') {
      return { valid: false, message: `Block at index ${i} must have a string "type".` };
    }
    if (!ALLOWED_BLOCK_TYPES.has(node.type)) {
      return { valid: false, message: `Unknown block type '${node.type}'.` };
    }

    const attrs = node.attrs;
    if (attrs !== undefined && !isRecord(attrs)) {
      return { valid: false, message: `Block '${node.type}' attrs must be an object.` };
    }

    if (node.type === 'heading' && attrs?.level !== undefined) {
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

    if (node.type === 'gallery' && attrs?.images !== undefined) {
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
      if (attrs?.columns !== undefined && attrs.columns !== 2 && attrs.columns !== 3) {
        return { valid: false, message: 'Columns block "columns" must be 2 or 3.' };
      }
      if (
        attrs?.items !== undefined &&
        (!Array.isArray(attrs.items) || attrs.items.length > 3 || attrs.items.some((x) => typeof x !== 'string'))
      ) {
        return { valid: false, message: 'Columns block "items" must be an array of up to 3 strings.' };
      }
    }

    if (node.type === 'button') {
      if (attrs?.label !== undefined && typeof attrs.label !== 'string') {
        return { valid: false, message: 'Button block "label" must be a string.' };
      }
      if (attrs?.url !== undefined && (typeof attrs.url !== 'string' || !isSafeUrl(attrs.url))) {
        return { valid: false, message: 'Button block "url" must be a safe URL string.' };
      }
      if (
        attrs?.style !== undefined &&
        attrs.style !== 'primary' &&
        attrs.style !== 'secondary' &&
        attrs.style !== 'outline'
      ) {
        return { valid: false, message: 'Button block "style" must be primary, secondary, or outline.' };
      }
    }

    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) {
        return { valid: false, message: `Block '${node.type}' content must be an array.` };
      }
      const childResult = validateContentBlocks(node.content);
      if (!childResult.valid) return childResult;
    }
  }
  return { valid: true };
}
