/**
 * @module services/content/term-service.ts
 * @description Term rules: parent cycle check, merge, and the terms:manage permission for older sites.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { inTransaction, sqlFor } from '../schema/model-service.js';

const permissionReady = new WeakSet<DatabaseConnection>();
const MAX_DEPTH = 50;

/** True when making `parentId` the parent of `termId` would loop (parent is the term itself or one of its descendants). */
export async function wouldCreateTermCycle(conn: DatabaseConnection, termId: string, parentId: string): Promise<boolean> {
  const sql = sqlFor(conn);
  let cursor: string | null = parentId;
  for (let depth = 0; cursor && depth < MAX_DEPTH; depth++) {
    if (cursor === termId) return true;
    const rows: Array<{ parent_id: string | null }> = (await sql.all('SELECT parent_id FROM terms WHERE id = ?', [cursor])) as Array<{ parent_id: string | null }>;
    cursor = rows[0]?.parent_id ?? null;
  }
  return cursor !== null; // deeper than MAX_DEPTH: refuse
}

/** Moves every post of `sourceId` to `targetId` (once each), re-parents children, then deletes the source. */
export async function mergeTerms(conn: DatabaseConnection, sourceId: string, targetId: string): Promise<void> {
  await inTransaction(conn, async (sql) => {
    await sql.run(
      'INSERT INTO post_terms (post_id, term_id) SELECT post_id, ? FROM post_terms WHERE term_id = ? AND post_id NOT IN (SELECT post_id FROM post_terms WHERE term_id = ?)',
      [targetId, sourceId, targetId]
    );
    await sql.run('DELETE FROM post_terms WHERE term_id = ?', [sourceId]);
    const src: Array<{ parent_id: string | null }> = (await sql.all('SELECT parent_id FROM terms WHERE id = ?', [sourceId])) as Array<{ parent_id: string | null }>;
    const newParent = src[0]?.parent_id === targetId ? null : (src[0]?.parent_id ?? null);
    // The target moves up too when it was a child of the source: leaving it
    // out would keep its parent_id pointing at the term being deleted.
    await sql.run('UPDATE terms SET parent_id = ? WHERE parent_id = ?', [newParent, sourceId]);
    await sql.run('DELETE FROM terms WHERE id = ?', [sourceId]);
  });
}

/** Sites installed before terms:manage existed: add the permission and give it to admin and editor. */
export async function ensureTermsPermission(conn: DatabaseConnection): Promise<void> {
  if (permissionReady.has(conn)) return;
  const sql = sqlFor(conn);
  const has = async (text: string, params: unknown[]) => (await sql.all(text, params)).length > 0;
  const addIfMissing = async (check: string, checkParams: unknown[], insert: string, params: unknown[]) => {
    if (await has(check, checkParams)) return;
    try {
      await sql.run(insert, params);
    } catch (err) {
      if (!(await has(check, checkParams))) throw err;
    }
  };
  await addIfMissing('SELECT 1 AS x FROM permissions WHERE id = ?', ['terms:manage'], 'INSERT INTO permissions (id, description) VALUES (?, ?)', ['terms:manage', 'Rename, merge, reorder and delete categories, tags and other terms']);
  for (const role of ['admin', 'editor']) {
    if (await has('SELECT 1 AS x FROM roles WHERE id = ?', [role])) {
      await addIfMissing(
        'SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?',
        [role, 'terms:manage'],
        'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
        [role, 'terms:manage']
      );
    }
  }
  permissionReady.add(conn);
}
