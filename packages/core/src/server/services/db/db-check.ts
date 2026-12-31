/**
 * @module services/db/db-check.ts
 * @description Read-only database integrity check (`mayo db:check`). Several
 * relations are enforced in the service layer rather than by a foreign key
 * (historical tables, cross-engine portability), so this counts orphan rows
 * for each known relation on any engine, and on SQLite also runs
 * `integrity_check` and `foreign_key_check`. It never writes or repairs:
 * the report names the relation and the count so the owner can decide.
 */

import { sql } from 'drizzle-orm';
import type { DatabaseConnection } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';

/** [child table, child column, parent table] — child values with no parent row are orphans. */
export const ORPHAN_RELATIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['sessions', 'user_id', 'users'],
  ['application_passwords', 'user_id', 'users'],
  ['passkeys', 'user_id', 'users'],
  ['password_reset_tokens', 'user_id', 'users'],
  ['user_totp', 'user_id', 'users'],
  ['posts', 'author_id', 'users'],
  ['posts', 'parent_id', 'posts'],
  ['post_revisions', 'post_id', 'posts'],
  ['post_custom_fields', 'post_id', 'posts'],
  ['post_custom_fields', 'field_definition_id', 'custom_field_definitions'],
  ['custom_field_definitions', 'post_type_id', 'custom_post_types'],
  ['post_terms', 'post_id', 'posts'],
  ['post_terms', 'term_id', 'terms'],
  ['terms', 'parent_id', 'terms'],
  ['comments', 'post_id', 'posts'],
  ['comments', 'parent_id', 'comments'],
  ['media_assets', 'folder_id', 'media_folders'],
  ['media_folders', 'parent_id', 'media_folders'],
  ['form_submissions', 'form_id', 'forms'],
  ['webhook_deliveries', 'webhook_id', 'webhooks'],
  ['role_permissions', 'role_id', 'roles'],
  ['role_permissions', 'permission_id', 'permissions'],
  ['users', 'role_id', 'roles'],
];

export interface DbCheckReport {
  ok: boolean;
  dialect: string;
  /** SQLite only: `integrity_check` result ('ok' when healthy); null on other engines. */
  integrityCheck: string | null;
  /** SQLite only: rows from `foreign_key_check`; null on other engines. */
  foreignKeyViolations: number | null;
  orphans: Array<{ relation: string; count: number }>;
  /** Relations that could not be checked (missing table on an old database), named, never hidden. */
  skipped: string[];
}

async function countOrphans(conn: DatabaseConnection, child: string, column: string, parent: string): Promise<number> {
  // Table/column names come only from the fixed ORPHAN_RELATIONS list above.
  const query = `SELECT COUNT(*) AS n FROM ${child} c LEFT JOIN ${parent} p ON p.id = c.${column} WHERE c.${column} IS NOT NULL AND p.id IS NULL`;
  if (conn.sqlite) {
    // Through Drizzle + execGet, not a raw prepare: the adapter waits for a
    // foreign open transaction instead of joining it (ratchet #80).
    return (await execGet<{ n: number }>({ get: () => (conn.db as unknown as { get: (q: unknown) => { n: number } }).get(sql.raw(query)) }))!.n;
  }
  const result = (await (conn.db as unknown as { execute: (q: unknown) => Promise<unknown> }).execute(sql.raw(query))) as
    | Array<{ n: number | string }>
    | { rows: Array<{ n: number | string }> }
    | [Array<{ n: number | string }>, unknown];
  const rows = Array.isArray(result) ? (Array.isArray(result[0]) ? result[0] : result) : result.rows;
  return Number((rows as Array<{ n: number | string }>)[0]?.n ?? 0);
}

export async function checkDatabase(conn: DatabaseConnection): Promise<DbCheckReport> {
  const orphans: DbCheckReport['orphans'] = [];
  const skipped: string[] = [];
  for (const [child, column, parent] of ORPHAN_RELATIONS) {
    try {
      const count = await countOrphans(conn, child, column, parent);
      if (count > 0) orphans.push({ relation: `${child}.${column} -> ${parent}.id`, count });
    } catch {
      skipped.push(`${child}.${column} -> ${parent}.id`);
    }
  }
  let integrityCheck: string | null = null;
  let foreignKeyViolations: number | null = null;
  if (conn.sqlite) {
    integrityCheck = conn.sqlite.pragma('integrity_check', { simple: true }) as string;
    foreignKeyViolations = (conn.sqlite.pragma('foreign_key_check') as unknown[]).length;
  }
  const ok = orphans.length === 0 && (integrityCheck === null || integrityCheck === 'ok') && (foreignKeyViolations ?? 0) === 0;
  return { ok, dialect: conn.dialect, integrityCheck, foreignKeyViolations, orphans, skipped };
}

export function formatDbCheck(report: DbCheckReport): string {
  const lines = [`Database check (${report.dialect}): ${report.ok ? 'ok' : 'PROBLEMS FOUND'}`];
  if (report.integrityCheck !== null) lines.push(`  integrity_check: ${report.integrityCheck}`);
  if (report.foreignKeyViolations !== null) lines.push(`  foreign_key_check violations: ${report.foreignKeyViolations}`);
  for (const o of report.orphans) lines.push(`  orphan rows: ${o.relation}: ${o.count}`);
  if (report.skipped.length) lines.push(`  not checked (missing table?): ${report.skipped.join(', ')}`);
  if (!report.ok) lines.push('Nothing was changed. Take a backup before repairing orphan rows by hand.');
  return lines.join('\n');
}
