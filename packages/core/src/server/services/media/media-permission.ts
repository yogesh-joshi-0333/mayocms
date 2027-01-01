/**
 * @module services/media/media-permission.ts
 * @description The media:read permission for sites installed before it existed (task 64).
 * Browsing the library used to need posts:read, which every public member (subscriber) has. The routes
 * now ask for media:read, or posts:create so that older custom writing roles keep the picture picker.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { sqlFor } from '../schema/model-service.js';

const permissionReady = new WeakSet<DatabaseConnection>();

/** Roles that could already browse the library through posts:read, minus subscriber. */
const GRANT_ROLES = ['super-admin', 'admin', 'editor', 'author', 'contributor'];

/** Sites installed before media:read existed: add the permission and give it to the roles above. */
export async function ensureMediaPermission(conn: DatabaseConnection): Promise<void> {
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
  await addIfMissing('SELECT 1 AS x FROM permissions WHERE id = ?', ['media:read'], 'INSERT INTO permissions (id, description) VALUES (?, ?)', ['media:read', 'Browse the media library']);
  for (const role of GRANT_ROLES) {
    if (await has('SELECT 1 AS x FROM roles WHERE id = ?', [role])) {
      await addIfMissing(
        'SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?',
        [role, 'media:read'],
        'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
        [role, 'media:read']
      );
    }
  }
  permissionReady.add(conn);
}

/** Test hook: forget that this connection was already checked (mirrors the audit permission). */
export function resetMediaPermissionCheck(conn: DatabaseConnection): void {
  permissionReady.delete(conn);
}
