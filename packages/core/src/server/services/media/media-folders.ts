/**
 * @module services/media/media-folders.ts
 * @description Folders for the media library (task 65): a tree of named folders and moving files into them.
 * A file is in at most one folder (null = top level). Deleting a folder moves its files and subfolders up one level.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { mediaAssets, mediaFolders } from '../../db/schema.js';
import { MediaError } from './media-service.js';

export interface MediaFolderDTO {
  id: string;
  name: string;
  parentId: string | null;
  /** Files directly in this folder. */
  fileCount: number;
  createdAt: string;
}

const MAX_DEPTH = 8;

function cleanName(name: string): string {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!n) throw new MediaError('VALIDATION_ERROR', 'A folder needs a name.', 400);
  if (n.length > 80) throw new MediaError('VALIDATION_ERROR', 'A folder name can be at most 80 characters.', 400);
  if (/[/\\<>]/.test(n)) throw new MediaError('VALIDATION_ERROR', 'A folder name cannot contain / \\ < or >.', 400);
  return n;
}

async function loadFolder(db: MayoDB, id: string) {
  return execGet(db.select().from(mediaFolders).where(eq(mediaFolders.id, id)));
}

export async function assertFolderExists(db: MayoDB, id: string): Promise<void> {
  if (!(await loadFolder(db, id))) throw new MediaError('FOLDER_NOT_FOUND', 'That media folder does not exist.', 404);
}

async function depthOf(db: MayoDB, id: string | null): Promise<number> {
  let depth = 0;
  let cur = id;
  const seen = new Set<string>();
  while (cur) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const row = await loadFolder(db, cur);
    if (!row) break;
    depth += 1;
    cur = row.parentId ?? null;
  }
  return depth;
}

/** How many levels the folder and everything inside it occupy (1 for a leaf). */
async function subtreeHeight(db: MayoDB, id: string): Promise<number> {
  const folders = await execAll(db.select({ id: mediaFolders.id, parentId: mediaFolders.parentId }).from(mediaFolders));
  const children = new Map<string, string[]>();
  for (const f of folders) {
    if (!f.parentId) continue;
    children.set(f.parentId, [...(children.get(f.parentId) ?? []), f.id]);
  }
  const height = (cur: string, seen: Set<string>): number => {
    if (seen.has(cur)) return 0;
    seen.add(cur);
    const kids = children.get(cur) ?? [];
    return 1 + (kids.length ? Math.max(...kids.map((k) => height(k, seen))) : 0);
  };
  return height(id, new Set());
}

export async function listMediaFolders(db: MayoDB): Promise<MediaFolderDTO[]> {
  const folders = await execAll(db.select().from(mediaFolders).orderBy(asc(mediaFolders.name)));
  const counts = await execAll(db
    .select({ folderId: mediaAssets.folderId, count: sql<number>`count(*)` })
    .from(mediaAssets)
    .where(and(sql`${mediaAssets.folderId} IS NOT NULL`, sql`${mediaAssets.deletedAt} IS NULL`))
    .groupBy(mediaAssets.folderId));
  const byFolder = new Map(counts.map((c) => [c.folderId, Number(c.count)]));
  return folders.map((f) => ({
    id: f.id,
    name: f.name,
    parentId: f.parentId ?? null,
    fileCount: byFolder.get(f.id) ?? 0,
    createdAt: f.createdAt,
  }));
}

async function assertNameFree(db: MayoDB, name: string, parentId: string | null, exceptId?: string): Promise<void> {
  const siblings = await execAll(db.select().from(mediaFolders));
  const clash = siblings.find((f) => (f.parentId ?? null) === parentId && f.id !== exceptId && f.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new MediaError('FOLDER_EXISTS', 'A folder with that name already exists here.', 409);
}

export async function createMediaFolder(db: MayoDB, input: { name: string; parentId?: string | null }): Promise<MediaFolderDTO> {
  const name = cleanName(input.name);
  const parentId = input.parentId ?? null;
  if (parentId) {
    await assertFolderExists(db, parentId);
    if ((await depthOf(db, parentId)) >= MAX_DEPTH) throw new MediaError('FOLDER_TOO_DEEP', `Folders can be nested at most ${MAX_DEPTH} levels deep.`, 400);
  }
  await assertNameFree(db, name, parentId);
  const id = randomUUID();
  await execRun(db.insert(mediaFolders).values({ id, name, parentId, createdAt: new Date().toISOString() }));
  return { id, name, parentId, fileCount: 0, createdAt: new Date().toISOString() };
}

export async function updateMediaFolder(db: MayoDB, id: string, input: { name?: string; parentId?: string | null }): Promise<void> {
  const folder = await loadFolder(db, id);
  if (!folder) throw new MediaError('FOLDER_NOT_FOUND', 'That media folder does not exist.', 404);
  const name = input.name !== undefined ? cleanName(input.name) : folder.name;
  const parentId = input.parentId !== undefined ? input.parentId : (folder.parentId ?? null);
  if (parentId) {
    await assertFolderExists(db, parentId);
    // Moving a folder under itself or one of its own descendants would cut it off from the tree.
    let cur: string | null = parentId;
    const seen = new Set<string>();
    while (cur) {
      if (cur === id) throw new MediaError('FOLDER_CYCLE', 'A folder cannot be moved inside itself.', 400);
      if (seen.has(cur)) break;
      seen.add(cur);
      cur = (await loadFolder(db, cur))?.parentId ?? null;
    }
    // The whole subtree moves with the folder, so its height counts too:
    // a 3-deep branch under a 6-deep folder would bury its last folder at 9.
    if ((await depthOf(db, parentId)) + (await subtreeHeight(db, id)) > MAX_DEPTH) {
      throw new MediaError('FOLDER_TOO_DEEP', `Folders can be nested at most ${MAX_DEPTH} levels deep.`, 400);
    }
  }
  await assertNameFree(db, name, parentId, id);
  await execRun(db.update(mediaFolders).set({ name, parentId }).where(eq(mediaFolders.id, id)));
}

/** Deletes the folder; its files (trashed ones too, so a restore lands in the parent) and subfolders move up. No file is deleted. */
export async function deleteMediaFolder(db: MayoDB, id: string): Promise<{ movedFiles: number; movedFolders: number }> {
  const folder = await loadFolder(db, id);
  if (!folder) throw new MediaError('FOLDER_NOT_FOUND', 'That media folder does not exist.', 404);
  const parentId = folder.parentId ?? null;
  const files = await execAll(db.select({ id: mediaAssets.id }).from(mediaAssets).where(eq(mediaAssets.folderId, id)));
  const subs = await execAll(db.select({ id: mediaFolders.id }).from(mediaFolders).where(eq(mediaFolders.parentId, id)));
  await execRun(db.update(mediaAssets).set({ folderId: parentId }).where(eq(mediaAssets.folderId, id)));
  await execRun(db.update(mediaFolders).set({ parentId }).where(eq(mediaFolders.parentId, id)));
  await execRun(db.delete(mediaFolders).where(eq(mediaFolders.id, id)));
  return { movedFiles: files.length, movedFolders: subs.length };
}

/** Moves files into a folder (null = top level); with `ownerId` only that user's files move. Returns how many were moved. */
export async function moveMediaToFolder(db: MayoDB, ids: string[], folderId: string | null, ownerId?: string): Promise<number> {
  if (folderId) await assertFolderExists(db, folderId);
  const unique = [...new Set(ids)];
  if (!unique.length) return 0;
  const found = await execAll(db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(and(inArray(mediaAssets.id, unique), sql`${mediaAssets.deletedAt} IS NULL`, ownerId ? eq(mediaAssets.uploadedBy, ownerId) : undefined)));
  if (!found.length) return 0;
  await execRun(db.update(mediaAssets).set({ folderId }).where(inArray(mediaAssets.id, found.map((f) => f.id))));
  return found.length;
}
