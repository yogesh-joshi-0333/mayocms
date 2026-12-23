/**
 * @module services/ai/tables.ts
 * @description AI tables (proposals, settings, audit log), created on first use on every database
 * engine. Listed in AI_TABLES so backups, restores and db:switch copy them (they are not Drizzle
 * migrations). Kept free of other AI code so the database tools can import it.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { sqlFor, type Sql } from '../schema/model-service.js';

export const AI_TABLES = ['mayo_ai_settings', 'mayo_ai_proposals', 'mayo_ai_audit'];

const ready = new WeakSet<DatabaseConnection>();

/** Creates the AI tables on first use (VARCHAR keys: MySQL cannot index TEXT). */
export async function ensureAiTables(conn: DatabaseConnection): Promise<Sql> {
  const sql = sqlFor(conn);
  if (!ready.has(conn)) {
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_ai_proposals (id VARCHAR(64) PRIMARY KEY, tool VARCHAR(100) NOT NULL, input TEXT NOT NULL, target VARCHAR(255) NOT NULL, ' +
        'diff TEXT NOT NULL, base_hash VARCHAR(64) NOT NULL, status VARCHAR(20) NOT NULL, claim VARCHAR(64), author_id VARCHAR(64) NOT NULL, author_name VARCHAR(255), ' +
        'via VARCHAR(20) NOT NULL, reviewer_id VARCHAR(64), reviewer_name VARCHAR(255), note TEXT, result TEXT, after_hash VARCHAR(64), backup VARCHAR(255), ' +
        'created_at VARCHAR(40) NOT NULL, reviewed_at VARCHAR(40))'
    );
    await sql.run('CREATE TABLE IF NOT EXISTS mayo_ai_settings (name VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL)');
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_ai_audit (id VARCHAR(64) PRIMARY KEY, created_at VARCHAR(40) NOT NULL, user_id VARCHAR(64) NOT NULL, username VARCHAR(255), ' +
        'via VARCHAR(20) NOT NULL, tool VARCHAR(100) NOT NULL, input_summary TEXT, outcome VARCHAR(20) NOT NULL, detail TEXT, proposal_id VARCHAR(64))'
    );
    ready.add(conn);
  }
  return sql;
}
