/**
 * @module services/content/ordering-service.ts
 * @description Manual (drag) order for posts and terms (task 61). The
 * stored `menu_order` is spaced (10, 20, 30, ...) so a later single-item
 * move can land between neighbours; lower shows first within one parent
 * group, with the title/name as the tiebreak for rows never reordered.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { inTransaction } from '../schema/model-service.js';

export const MENU_ORDER_MIN = -1_000_000;
export const MENU_ORDER_MAX = 1_000_000;
export const REORDER_MAX_IDS = 500;

export interface ReorderItem {
  id: string;
  menuOrder: number;
}

export type ReorderResult =
  | { ok: true; items: ReorderItem[] }
  | { ok: false; code: 'REORDER_INVALID'; message: string };

/** Next append position in a group: past the current last item. */
export function appendMenuOrder(currentMax: number | null | undefined): number {
  const max = typeof currentMax === 'number' && Number.isFinite(currentMax) ? currentMax : 0;
  return Math.min(MENU_ORDER_MAX, Math.max(10, max + 10));
}

interface Scope {
  table: 'posts' | 'terms';
  /** Column that scopes the group besides the parent: post_type_slug / taxonomy_slug. */
  scopeColumn: 'post_type_slug' | 'taxonomy_slug';
  scopeValue: string;
  parentId: string | null;
  /** Extra guard per row (for posts: the caller may only move their own). */
  mayMove?: (row: Record<string, unknown>) => boolean;
}

/**
 * Renumber `ids` to 10, 20, 30, ... in the given order, in one
 * transaction. Every id must exist in the same scope and parent group;
 * one foreign id refuses the whole reorder and changes nothing.
 */
export async function reorderInGroup(conn: DatabaseConnection, scope: Scope, ids: string[]): Promise<ReorderResult> {
  if (ids.length === 0 || ids.length > REORDER_MAX_IDS || new Set(ids).size !== ids.length) {
    return { ok: false, code: 'REORDER_INVALID', message: 'Send each id once, between 1 and 500 of them.' };
  }
  return inTransaction(conn, async (sql) => {
    const marks = ids.map(() => '?').join(',');
    const rows = (await sql.all(
      `SELECT id, parent_id, ${scope.scopeColumn} AS scope_value${scope.table === 'posts' ? ', author_id' : ''} FROM ${scope.table} WHERE id IN (${marks})`,
      ids
    )) as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    for (const id of ids) {
      const row = byId.get(id);
      if (!row || String(row.scope_value) !== scope.scopeValue || (row.parent_id ?? null) !== scope.parentId) {
        return { ok: false as const, code: 'REORDER_INVALID' as const, message: 'Every item must belong to the same group.' };
      }
      if (scope.mayMove && !scope.mayMove(row)) {
        return { ok: false as const, code: 'REORDER_INVALID' as const, message: 'You can only reorder your own items.' };
      }
    }
    const items: ReorderItem[] = [];
    for (let i = 0; i < ids.length; i++) {
      const menuOrder = (i + 1) * 10;
      await sql.run(`UPDATE ${scope.table} SET menu_order = ? WHERE id = ?`, [menuOrder, ids[i]]);
      items.push({ id: ids[i]!, menuOrder });
    }
    return { ok: true as const, items };
  });
}
