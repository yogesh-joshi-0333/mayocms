/**
 * @module editor/editor-a11y.ts
 * @description Plain helpers behind the editor's accessibility features: alt text for inserted
 * images (never the file name), the pre-publish list of images missing a description,
 * heading-order notices, the List View outline and reorder, and the block inserter's
 * categories and search. Kept free of React and TipTap so they can be unit-tested directly.
 */

export type EditorBlock = Record<string, unknown>;

function attrsOf(block: EditorBlock): Record<string, unknown> {
  return block.attrs && typeof block.attrs === 'object' ? (block.attrs as Record<string, unknown>) : {};
}

function textOf(block: EditorBlock): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    if (Array.isArray(record.content)) record.content.forEach(walk);
  };
  walk(block);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function short(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * What alt text an image inserted from the media library starts with. A file name is never a
 * description, so it is never used: the alt starts empty (or with the description already
 * written in the library) and the author is asked to describe the image or mark it decorative.
 * An image already marked decorative in the library needs no choice again.
 */
export function insertedImageAlt(asset: {
  altText?: string | null;
  originalName?: string;
  decorative?: boolean;
}): { alt: string; decorative: boolean; needsChoice: boolean } {
  if (asset.decorative) return { alt: '', decorative: true, needsChoice: false };
  return { alt: (asset.altText ?? '').trim(), decorative: false, needsChoice: true };
}

/**
 * How a file picked in the media library goes into the post. The library holds more than
 * pictures; putting a PDF or a song in as an image block left a broken picture in the post.
 */
export function insertKindForMedia(mimeType: string): 'image' | 'audio' | 'video' | 'link' {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  return 'link';
}

export interface MissingAlt {
  /** Index of the top-level block that holds the image, for the jump link. */
  blockIndex: number;
  kind: 'image' | 'gallery' | 'beforeAfter';
  label: string;
}

/**
 * Whether a picture address will actually render, mirroring the server renderer's
 * safeUrl/sanitizeHref (tiptap-html.ts): empty, "#" and unsafe schemes render
 * nothing, so they must not be listed — or block publishing — as missing alt.
 */
function rendersPicture(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const url = raw.trim();
  if (!url || url === '#') return false;
  if (url.startsWith('//') || url.startsWith('/\\')) return false;
  if (url.startsWith('/') || url.startsWith('#')) return true;
  try {
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

/**
 * Images with no description that are not marked decorative, anywhere in the document
 * (including inside other blocks and galleries). Decorative images render alt="" on purpose
 * and are never listed; neither are pictures with no usable address, which render nothing.
 */
export function findMissingAlt(blocks: EditorBlock[]): MissingAlt[] {
  const missing: MissingAlt[] = [];
  const visit = (node: unknown, blockIndex: number): void => {
    if (!node || typeof node !== 'object') return;
    const block = node as EditorBlock;
    const attrs = attrsOf(block);
    if (block.type === 'image') {
      const alt = typeof attrs.alt === 'string' ? attrs.alt.trim() : '';
      if (rendersPicture(attrs.src) && !alt && attrs.decorative !== true) {
        missing.push({ blockIndex, kind: 'image', label: `Image in block ${blockIndex + 1} has no description` });
      }
    } else if (block.type === 'beforeAfter') {
      // One description covers both pictures (the renderer adds "(before)"/"(after)").
      // Without it the alt falls back to the bare labels, which describe nothing.
      // The block renders nothing until both pictures are set, so only list it then.
      const alt = typeof attrs.alt === 'string' ? attrs.alt.trim() : '';
      const renders = rendersPicture(attrs.beforeUrl) && rendersPicture(attrs.afterUrl);
      if (renders && !alt) {
        missing.push({ blockIndex, kind: 'beforeAfter', label: `Before/after pictures in block ${blockIndex + 1} have no description` });
      }
    } else if (block.type === 'gallery' && Array.isArray(attrs.images)) {
      attrs.images.forEach((img, i) => {
        if (!img || typeof img !== 'object') return;
        const image = img as Record<string, unknown>;
        const alt = typeof image.alt === 'string' ? image.alt.trim() : '';
        if (rendersPicture(image.url) && !alt && image.decorative !== true) {
          missing.push({
            blockIndex,
            kind: 'gallery',
            label: `Gallery image ${i + 1} in block ${blockIndex + 1} has no description`,
          });
        }
      });
    }
    if (Array.isArray(block.content)) block.content.forEach((child) => visit(child, blockIndex));
  };
  blocks.forEach((block, i) => visit(block, i));
  return missing;
}

/**
 * The pre-publish check. Publishing is never blocked by default: missing descriptions are a
 * warning. Only when the site owner turned on the "require alt text" setting does the check block.
 */
export function publishAltCheck(
  blocks: EditorBlock[],
  requireAltText: boolean,
): { missing: MissingAlt[]; blocking: boolean } {
  const missing = findMissingAlt(blocks);
  return { missing, blocking: requireAltText && missing.length > 0 };
}

export interface HeadingSkip {
  blockIndex: number;
  level: number;
  previousLevel: number;
  message: string;
}

/**
 * Headings that jump more than one level deeper than the heading before them (H2 then H4).
 * The page title is the Heading 1, so a first content heading deeper than Heading 2 also
 * skips. Headings nested inside other blocks (details, quote) count in document order;
 * the notice points at the top-level block that holds the heading.
 */
export function findHeadingSkips(blocks: EditorBlock[]): HeadingSkip[] {
  const skips: HeadingSkip[] = [];
  let previousLevel = 1;
  const visit = (block: EditorBlock, blockIndex: number): void => {
    if (block.type === 'heading') {
      const level = attrsOf(block).level;
      if (typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= 6) {
        if (level > previousLevel + 1) {
          const text = short(textOf(block)) || 'Untitled heading';
          skips.push({
            blockIndex,
            level,
            previousLevel,
            message: `Heading order: "${text}" is a Heading ${level} after a Heading ${previousLevel}. Screen readers expect Heading ${previousLevel + 1} next.`,
          });
        }
        previousLevel = level;
      }
    }
    if (Array.isArray(block.content)) {
      for (const child of block.content) {
        if (child && typeof child === 'object') visit(child as EditorBlock, blockIndex);
      }
    }
  };
  blocks.forEach((block, blockIndex) => visit(block, blockIndex));
  return skips;
}

const BLOCK_NAMES: Record<string, string> = {
  paragraph: 'Paragraph',
  heading: 'Heading',
  bulletList: 'Bullet list',
  orderedList: 'Numbered list',
  blockquote: 'Quote',
  image: 'Image',
  gallery: 'Gallery',
  hero: 'Hero',
  callout: 'Callout',
  form: 'Form',
  columns: 'Columns',
  button: 'Button',
  table: 'Table',
  design: 'Visual design',
  codeBlock: 'Code',
  horizontalRule: 'Divider',
  embed: 'Embed',
  toc: 'Contents list',
  details: 'Show more',
  beforeAfter: 'Before / after pictures',
  video: 'Video file',
  audio: 'Audio file',
  footnote: 'Footnote',
  rawHtml: 'Plugin output',
};

/** One plain-words line per top-level block, for the List View outline. */
export function blockOutline(blocks: EditorBlock[]): Array<{ index: number; type: string; label: string }> {
  return blocks.map((block, index) => {
    const type = typeof block.type === 'string' ? block.type : 'block';
    const attrs = attrsOf(block);
    let detail = '';
    if (type === 'heading') {
      const level = typeof attrs.level === 'number' ? attrs.level : 2;
      return { index, type, label: `Heading ${level}: ${short(textOf(block)) || 'Untitled'}` };
    }
    if (type === 'image') {
      detail = attrs.decorative === true ? 'decorative' : short(typeof attrs.alt === 'string' ? attrs.alt.trim() : '') || 'no description';
    } else if (type === 'gallery') {
      const count = Array.isArray(attrs.images) ? attrs.images.length : 0;
      detail = `${count} image${count === 1 ? '' : 's'}`;
    } else if (type === 'hero') {
      detail = short(typeof attrs.title === 'string' ? attrs.title : '');
    } else if (type === 'button') {
      detail = short(typeof attrs.label === 'string' ? attrs.label : '');
    } else if (type === 'toc') {
      detail = short(typeof attrs.title === 'string' ? attrs.title : '');
    } else if (type === 'details') {
      detail = short(typeof attrs.summary === 'string' ? attrs.summary : '');
    } else if (type === 'beforeAfter') {
      detail = short(typeof attrs.alt === 'string' ? attrs.alt.trim() : '') || 'no description';
    } else if (type === 'video' || type === 'audio' || type === 'embed') {
      detail = short(typeof attrs.title === 'string' ? attrs.title : '');
    } else {
      detail = short(textOf(block));
    }
    const name = BLOCK_NAMES[type] ?? 'Block';
    return { index, type, label: detail ? `${name}: ${detail}` : name };
  });
}

/** A copy of the blocks with one moved to a new position; impossible moves change nothing. */
export function moveBlock<T>(blocks: T[], from: number, to: number): T[] {
  if (from < 0 || from >= blocks.length || to < 0 || to >= blocks.length || from === to) return [...blocks];
  const next = [...blocks];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

export interface InserterItem {
  id: string;
  label: string;
  category: string;
  keywords?: string;
}

/** Inserter items grouped by category (in first-seen order), filtered by a search word. */
export function groupInserterItems(
  items: InserterItem[],
  query: string,
): Array<{ category: string; items: InserterItem[] }> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups: Array<{ category: string; items: InserterItem[] }> = [];
  for (const item of items) {
    const haystack = `${item.label} ${item.category} ${item.keywords ?? ''}`.toLowerCase();
    if (!words.every((word) => haystack.includes(word))) continue;
    let group = groups.find((g) => g.category === item.category);
    if (!group) {
      group = { category: item.category, items: [] };
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/** Blocks for what is typed after "/": a word of the name or of a keyword starts with it, names first. */
export function slashMatches<T extends { label: string; keywords: string }>(items: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  const starts = (text: string) => text.toLowerCase().split(/[^\p{L}\d]+/u).some((word) => word.startsWith(q));
  return [...items.filter((i) => starts(i.label)), ...items.filter((i) => !starts(i.label) && starts(i.keywords))];
}
