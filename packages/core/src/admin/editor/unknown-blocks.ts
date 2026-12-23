/**
 * @module admin/editor/unknown-blocks.ts
 * @description TipTap replaces the whole document with an empty one when it meets a single block it does not know, and
 * saving would then erase the post. Blocks this editor cannot load are shown as a card and saved back unchanged.
 */

type Block = Record<string, unknown>;

export const UNKNOWN_BLOCK = 'unknownBlock';

/** True when the editor's schema can load the block. */
export function canLoadBlock(schema: { nodeFromJSON(json: unknown): unknown }, block: Block): boolean {
  try {
    schema.nodeFromJSON(block);
    return true;
  } catch {
    return false;
  }
}

/** Wraps every block the editor cannot load in a placeholder that carries the original. */
export function protectBlocks(blocks: Block[], canLoad: (block: Block) => boolean): Block[] {
  return blocks.map((b) => (canLoad(b) ? b : { type: UNKNOWN_BLOCK, attrs: { json: JSON.stringify(b) } }));
}

/** Puts the originals back before saving. */
export function restoreBlocks(blocks: Block[]): Block[] {
  return blocks.map((b) => (b.type === UNKNOWN_BLOCK ? (JSON.parse(String((b.attrs as { json?: unknown } | undefined)?.json)) as Block) : b));
}
