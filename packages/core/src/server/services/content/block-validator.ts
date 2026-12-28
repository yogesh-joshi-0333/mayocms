import { getBlockDefinition, type BlockAttrSchema, type BlockDefinition } from '../../../shared/block-registry.js';
import { sanitizeHref } from './tiptap-html.js';

/**
 * Validates stored post blocks against the core block registry
 * (`src/shared/block-registry.ts`): the registry is the one list of allowed block types and
 * their attribute schemas, shared with the editor inserter and the renderer. A failure names
 * the `path` of the offending block or attribute (for example `blocks[2].attrs.url`), which
 * the content routes return as 422 `BLOCK_INVALID`.
 *
 * Strictness is unchanged from the hand-written validator this replaced, apart from two
 * deliberate tightenings: a block `attrs.version` newer than the registry (or not an integer)
 * is rejected, and `rawHtml` `html`/`shortcode` must be strings when present (the renderer
 * already treated them as strings). Unknown blocks — including the internal renderer blocks
 * `pluginForm`/`serverHtml` — are rejected, so stored JSON can never claim server-made HTML.
 * Plugin blocks never reach here as their own type: they are shortcode paragraphs that expand
 * to `rawHtml`/`pluginForm` only while rendering.
 */

const MAX_DEPTH = 32;
const MAX_NODES = 5000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// TipTap stores unset optional attributes as null, so null counts as "not set".
function isUnset(v: unknown): v is null | undefined {
  return v === undefined || v === null;
}

// Same rule the renderer applies: anything it would turn into '#' is rejected.
function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  return !trimmed || trimmed === '#' || sanitizeHref(trimmed) !== '#';
}

export type BlockValidationResult =
  | { valid: true }
  | { valid: false; message: string; path: string; tooLarge?: true };

type Result = BlockValidationResult;

/** Serialized size cap for one post's blocks (bytes). */
export const MAX_BLOCKS_BYTES = 1_500_000;

export function validateContentBlocks(blocks: unknown[]): Result {
  let serialized: string;
  try {
    serialized = JSON.stringify(blocks);
  } catch {
    // Nesting deep enough to overflow JSON.stringify is far past MAX_DEPTH; reject, never throw.
    return fail(`Content is nested more than ${MAX_DEPTH} levels deep.`, 'blocks');
  }
  if (Buffer.byteLength(serialized) > MAX_BLOCKS_BYTES) {
    return {
      valid: false,
      message: `Content is larger than ${MAX_BLOCKS_BYTES} bytes.`,
      path: 'blocks',
      tooLarge: true,
    };
  }
  return validateLevel(blocks, 1, { nodes: 0 }, null, 'blocks');
}

function fail(message: string, path: string): Result {
  return { valid: false, message, path };
}

/** Checks one attribute value against its registry schema; returns an error message or null. */
function attrError(
  def: BlockDefinition,
  attr: string,
  schema: BlockAttrSchema,
  value: unknown,
  path: string,
): Result | null {
  const label = `Block '${def.name}' "${attr}"`;
  if (isUnset(value)) {
    return schema.required ? fail(`${label} is required.`, path) : null;
  }
  switch (schema.kind) {
    case 'string':
    case 'url': {
      if (typeof value !== 'string') return fail(`${label} must be a string.`, path);
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return fail(`${label} must be a string of at most ${schema.maxLength.toLocaleString('en-US')} characters.`, path);
      }
      if (schema.pattern && !schema.pattern.test(value)) {
        return fail(`${label} has an invalid format.`, path);
      }
      if (schema.kind === 'url' && schema.safeUrl && !isSafeUrl(value)) {
        return fail(`${label} must be an http(s) URL or a site path.`, path);
      }
      return null;
    }
    case 'enum': {
      if (typeof value !== 'string' || !(schema.values ?? []).includes(value)) {
        return fail(`${label} must be ${(schema.values ?? []).join(', ')}.`, path);
      }
      return null;
    }
    case 'int':
    case 'intEnum': {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return fail(`${label} must be an integer.`, path);
      }
      if (schema.kind === 'intEnum' && !(schema.values ?? []).includes(value)) {
        return fail(`${label} must be ${(schema.values ?? []).join(' or ')}.`, path);
      }
      if (schema.min !== undefined && value < schema.min) {
        return fail(`${label} must be an integer between ${schema.min} and ${schema.max}.`, path);
      }
      if (schema.max !== undefined && value > schema.max) {
        return fail(`${label} must be an integer between ${schema.min} and ${schema.max}.`, path);
      }
      return null;
    }
    case 'stringArray': {
      if (
        !Array.isArray(value) ||
        (schema.maxItems !== undefined && value.length > schema.maxItems) ||
        value.some((x) => typeof x !== 'string')
      ) {
        return fail(
          `${label} must be an array of${schema.maxItems !== undefined ? ` up to ${schema.maxItems}` : ''} strings.`,
          path,
        );
      }
      return null;
    }
    case 'intArray': {
      const bad =
        !Array.isArray(value) ||
        (schema.maxItems !== undefined && value.length > schema.maxItems) ||
        value.some(
          (x) =>
            typeof x !== 'number' ||
            !Number.isInteger(x) ||
            (schema.min !== undefined && x < schema.min) ||
            (schema.max !== undefined && x > schema.max),
        );
      return bad ? fail(`${label} must be null or an array of positive integers.`, path) : null;
    }
    case 'imageArray': {
      if (!Array.isArray(value)) {
        return fail(`${label} must be an array of { url: string, alt?: string }.`, path);
      }
      for (let i = 0; i < value.length; i++) {
        const img = value[i];
        if (!isRecord(img) || typeof img.url !== 'string') {
          return fail(`${label} must be an array of { url: string, alt?: string }.`, `${path}[${i}].url`);
        }
        if (!isSafeUrl(img.url)) {
          return fail(`${label} image url must be an http(s) URL or a site path.`, `${path}[${i}].url`);
        }
        if (!isUnset(img.alt) && typeof img.alt !== 'string') {
          return fail(`${label} image alt must be a string.`, `${path}[${i}].alt`);
        }
      }
      return null;
    }
    case 'object': {
      if (!isRecord(value)) return fail(`${label} must be an object.`, path);
      if (schema.maxLength !== undefined && JSON.stringify(value).length > schema.maxLength) {
        return fail(`${label} must be an object of at most ${Math.round(schema.maxLength / 1_000_000)} MB.`, path);
      }
      return null;
    }
  }
}

function validateAttrs(def: BlockDefinition, attrs: Record<string, unknown> | null | undefined, path: string): Result | null {
  const present = isUnset(attrs) ? {} : attrs;
  if (def.strictAttrs) {
    for (const key of Object.keys(present)) {
      if (!(key in def.attrs)) {
        const allowed = Object.keys(def.attrs);
        return fail(
          allowed.length > 0
            ? `Block '${def.name}' only accepts ${allowed.join(', ')}.`
            : `Block '${def.name}' takes no attributes.`,
          `${path}.attrs.${key}`,
        );
      }
    }
  }
  // A stored version newer than this Mayo understands must not be saved back mangled.
  if (!isUnset(present.version) && !('version' in def.attrs)) {
    if (typeof present.version !== 'number' || !Number.isInteger(present.version) || present.version < 1 || present.version > def.version) {
      return fail(
        `Block '${def.name}' version must be an integer between 1 and ${def.version}.`,
        `${path}.attrs.version`,
      );
    }
  }
  for (const [attr, schema] of Object.entries(def.attrs)) {
    const error = attrError(def, attr, schema, present[attr], `${path}.attrs.${attr}`);
    if (error) return error;
  }
  return null;
}

function validateLevel(
  blocks: unknown[],
  depth: number,
  seen: { nodes: number },
  parent: BlockDefinition | null,
  path: string,
): Result {
  if (depth > MAX_DEPTH) {
    return fail(`Content is nested more than ${MAX_DEPTH} levels deep.`, path);
  }
  for (let i = 0; i < blocks.length; i++) {
    const blockPath = `${path}[${i}]`;
    if (++seen.nodes > MAX_NODES) {
      return fail(`Content has more than ${MAX_NODES} nodes.`, blockPath);
    }
    const node = blocks[i];
    if (!isRecord(node) || typeof node.type !== 'string') {
      return fail(`Block at index ${i} must have a string "type".`, blockPath);
    }
    const def = getBlockDefinition(node.type);
    if (!def) {
      return fail(`Unknown block type '${node.type}'.`, blockPath);
    }

    const attrs = node.attrs;
    if (!isUnset(attrs) && !isRecord(attrs)) {
      return fail(`Block '${node.type}' attrs must be an object.`, `${blockPath}.attrs`);
    }

    if (parent?.enforceChildren && !parent.allowedChildren.includes(node.type)) {
      return fail(`Block '${parent.name}' cannot contain '${node.type}'.`, blockPath);
    }
    if (def.requiredParent && parent?.name !== def.requiredParent) {
      return fail(`Block '${node.type}' must be inside '${def.requiredParent}'.`, blockPath);
    }
    if (def.name === 'table' && (!Array.isArray(node.content) || node.content.length === 0)) {
      return fail("Block 'table' must contain at least one 'tableRow'.", `${blockPath}.content`);
    }
    if ((def.name === 'tableCell' || def.name === 'tableHeader') && Array.isArray(node.content)) {
      const bare = node.content.findIndex((child) => isRecord(child) && child.type === 'text');
      if (bare >= 0) {
        return fail(
          'Table cell content must be blocks (for example paragraphs), not bare text.',
          `${blockPath}.content[${bare}]`,
        );
      }
    }

    const attrResult = validateAttrs(def, attrs, blockPath);
    if (attrResult) return attrResult;

    if (!isUnset(node.content)) {
      if (!Array.isArray(node.content)) {
        return fail(`Block '${node.type}' content must be an array.`, `${blockPath}.content`);
      }
      const childResult = validateLevel(node.content, depth + 1, seen, def, `${blockPath}.content`);
      if (!childResult.valid) return childResult;
    }
  }
  return { valid: true };
}
