/**
 * @module editor/editor-text-tools.ts
 * @description Plain helpers behind the editor's word count and find & replace.
 * Kept free of React and TipTap so they can be unit-tested directly. Only text
 * nodes are touched: marks, addresses and block settings are left exactly as
 * they were, and a match that spans two text nodes (for example half bold) is
 * not replaced — the count says so honestly instead of mangling the marks.
 */

export type EditorBlock = Record<string, unknown>;

export interface EditorTextCounts {
  words: number;
  characters: number;
  /** Whole minutes at a plain 200 words a minute; 0 when there are no words. */
  readingMinutes: number;
}

function textNodes(blocks: EditorBlock[]): string[] {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    if (Array.isArray(record.content)) record.content.forEach(walk);
  };
  blocks.forEach(walk);
  return parts;
}

/** Words, characters and reading time of the writing itself (alt text and settings do not count). */
export function countEditorText(blocks: EditorBlock[]): EditorTextCounts {
  const text = textNodes(blocks).join(' ');
  // Runs on every key press: one pass, without a copy of the text per character (that took 19 ms in a very long post).
  const found = text.match(/\S+/g) ?? [];
  const words = found.length;
  const pairs = text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0;
  return {
    words,
    characters: found.reduce((sum, word) => sum + word.length, 0) + Math.max(0, words - 1) - pairs,
    readingMinutes: words === 0 ? 0 : Math.max(1, Math.ceil(words / 200)),
  };
}

export interface ReplaceResult {
  blocks: EditorBlock[];
  /** How many matches were replaced. */
  count: number;
}

/**
 * Replaces every literal match in the text nodes. The search text is never a
 * pattern. The input blocks are not changed; the returned copy keeps every
 * mark and attribute.
 */
export function replaceInBlocks(
  blocks: EditorBlock[],
  find: string,
  replace: string,
  options: { caseSensitive?: boolean } = {}
): ReplaceResult {
  if (!find) return { blocks, count: 0 };
  let count = 0;
  const needle = options.caseSensitive ? find : find.toLowerCase();
  const swap = (text: string): string => {
    const haystack = options.caseSensitive ? text : text.toLowerCase();
    let out = '';
    let at = 0;
    for (;;) {
      const found = haystack.indexOf(needle, at);
      if (found === -1) return out + text.slice(at);
      out += text.slice(at, found) + replace;
      at = found + find.length;
      count += 1;
    }
  };
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(walk);
    const record = node as Record<string, unknown>;
    const copy: Record<string, unknown> = { ...record };
    if (typeof record.text === 'string') copy.text = swap(record.text);
    if (Array.isArray(record.content)) copy.content = record.content.map(walk);
    return copy;
  };
  return { blocks: walk(blocks) as EditorBlock[], count };
}

/** How many literal matches find & replace would change, without changing anything. */
export function countInBlocks(blocks: EditorBlock[], find: string, options: { caseSensitive?: boolean } = {}): number {
  return replaceInBlocks(blocks, find, find, options).count;
}
