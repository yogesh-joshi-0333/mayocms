/**
 * @module services/content/editor-patterns.ts
 * @description Reusable blocks/patterns (task 69): a named list of editor blocks saved
 * once and inserted into any post. Stored as one private settings row (no new table);
 * every pattern is checked by the same block validator as a post before it is saved,
 * and again the blocks are only ever rendered through the normal block renderer.
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { validateContentBlocks } from './block-validator.js';

const KEY = 'editor_patterns';
export const MAX_PATTERNS = 50;
const MAX_PATTERN_BYTES = 200_000;
const MAX_TOTAL_BYTES = 1_000_000;

/** A refusal the admin may see as-is; anything else is a server fault, not a message for the client. */
export class PatternValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatternValidationError';
  }
}

export interface EditorPattern {
  id: string;
  name: string;
  blocks: Array<Record<string, unknown>>;
  createdBy: string | null;
  createdAt: string;
  updatedAt?: string;
}

/** Checks a create request; throws with a plain message the admin can show. */
export function validatePatternInput(input: { name?: unknown; blocks?: unknown }): {
  name: string;
  blocks: Array<Record<string, unknown>>;
} {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) throw new PatternValidationError('Give the pattern a name of at most 80 characters.');
  if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
    throw new PatternValidationError('A pattern needs at least one block.');
  }
  if (JSON.stringify(input.blocks).length > MAX_PATTERN_BYTES) {
    throw new PatternValidationError('This pattern is too large to save. Split it into smaller patterns.');
  }
  const check = validateContentBlocks(input.blocks);
  if (!check.valid) throw new PatternValidationError(`These blocks cannot be saved as a pattern: ${check.message}`);
  return { name, blocks: input.blocks as Array<Record<string, unknown>> };
}

async function readPatterns(db: MayoDB): Promise<EditorPattern[]> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, KEY)));
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!Array.isArray(parsed)) return [];
    // The stored row is re-checked with the same rules as a create: a damaged or
    // hand-edited row must not offer the editor blocks a post save would refuse,
    // and duplicate ids/names would make rename/delete hit the wrong pattern.
    const kept: EditorPattern[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const p of parsed as Array<Partial<EditorPattern>>) {
      if (kept.length >= MAX_PATTERNS) break;
      if (typeof p !== 'object' || p === null || typeof p.id !== 'string' || !p.id) continue;
      if (seenIds.has(p.id)) continue;
      let checked: { name: string; blocks: Array<Record<string, unknown>> };
      try {
        checked = validatePatternInput({ name: p.name, blocks: p.blocks });
      } catch {
        continue;
      }
      const nameKey = checked.name.toLowerCase();
      if (seenNames.has(nameKey)) continue;
      seenIds.add(p.id);
      seenNames.add(nameKey);
      kept.push({
        id: p.id,
        name: checked.name,
        blocks: checked.blocks,
        createdBy: typeof p.createdBy === 'string' ? p.createdBy : null,
        createdAt: typeof p.createdAt === 'string' ? p.createdAt : '',
        ...(typeof p.updatedAt === 'string' ? { updatedAt: p.updatedAt } : {}),
      });
    }
    return kept;
  } catch {
    return [];
  }
}

async function writePatterns(db: MayoDB, patterns: EditorPattern[]): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const value = JSON.stringify(patterns);
  if (value.length > MAX_TOTAL_BYTES) {
    throw new PatternValidationError('Saved patterns are full. Delete one before saving another.');
  }
  const updatedAt = new Date().toISOString();
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: KEY, value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } }),
  );
}

export async function listEditorPatterns(db: MayoDB): Promise<EditorPattern[]> {
  return readPatterns(db);
}

export async function createEditorPattern(
  db: MayoDB,
  input: { name?: unknown; blocks?: unknown },
  actorUserId: string | null,
): Promise<EditorPattern> {
  const { name, blocks } = validatePatternInput(input);
  const patterns = await readPatterns(db);
  if (patterns.length >= MAX_PATTERNS) {
    throw new PatternValidationError(`At most ${MAX_PATTERNS} patterns can be saved. Delete one first.`);
  }
  if (patterns.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    throw new PatternValidationError(`A pattern named "${name}" already exists.`);
  }
  const pattern: EditorPattern = {
    id: randomUUID(),
    name,
    blocks,
    createdBy: actorUserId,
    createdAt: new Date().toISOString(),
  };
  await writePatterns(db, [...patterns, pattern]);
  return pattern;
}

/**
 * Renames a pattern and/or replaces its blocks (same validation as create).
 * Null when there is no such pattern; throws with a plain message on a name
 * another pattern already uses or blocks the validator refuses.
 */
export async function updateEditorPattern(
  db: MayoDB,
  id: string,
  input: { name?: unknown; blocks?: unknown },
): Promise<EditorPattern | null> {
  const patterns = await readPatterns(db);
  const current = patterns.find((p) => p.id === id);
  if (!current) return null;
  if (input?.name === undefined && input?.blocks === undefined) {
    throw new PatternValidationError('Give a new name, new blocks, or both.');
  }
  const { name, blocks } = validatePatternInput({
    name: input.name === undefined ? current.name : input.name,
    blocks: input.blocks === undefined ? current.blocks : input.blocks,
  });
  if (patterns.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
    throw new PatternValidationError(`A pattern named "${name}" already exists.`);
  }
  const updated: EditorPattern = { ...current, name, blocks, updatedAt: new Date().toISOString() };
  await writePatterns(db, patterns.map((p) => (p.id === id ? updated : p)));
  return updated;
}

export async function deleteEditorPattern(db: MayoDB, id: string): Promise<boolean> {
  const patterns = await readPatterns(db);
  const kept = patterns.filter((p) => p.id !== id);
  if (kept.length === patterns.length) return false;
  await writePatterns(db, kept);
  return true;
}
