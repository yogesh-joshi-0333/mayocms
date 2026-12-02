/**
 * @module services/db/site-migrations.ts
 * @description The site developer's own SQL migrations (`<site>/migrations/*.sql`, made by
 * `mayo make:migration`). Applied in file-name order by `mayo db:migrate`, each once, recorded in
 * `mayo_site_migrations`. Separate from Mayo's own hash-locked core migrations.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { DatabaseConnection } from '../../db/client.js';

const TABLE = 'mayo_site_migrations';
const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${TABLE} (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`;

/** Applies pending `.sql` files from `migrationsDir`; returns the names it applied. */
export async function runSiteMigrations(connection: DatabaseConnection, migrationsDir: string): Promise<string[]> {
  if (!existsSync(migrationsDir)) return [];
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) return [];
  const applied: string[] = [];

  if (connection.sqlite) {
    const sqlite = connection.sqlite;
    sqlite.exec(CREATE_TABLE);
    const done = new Set((sqlite.prepare(`SELECT name FROM ${TABLE}`).all() as Array<{ name: string }>).map((r) => r.name));
    for (const file of files.filter((f) => !done.has(f))) {
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      try {
        sqlite.transaction(() => {
          sqlite.exec(sql);
          sqlite.prepare(`INSERT INTO ${TABLE} (name, applied_at) VALUES (?, ?)`).run(file, new Date().toISOString());
        })();
      } catch (err) {
        throw new Error(`Migration ${file} failed and was rolled back: ${err instanceof Error ? err.message : String(err)}`);
      }
      applied.push(file);
    }
    return applied;
  }

  // One pooled client per migration so BEGIN/COMMIT run on the same connection.
  const pool = connection.postgres!.pool as unknown as Pool;
  await pool.query(CREATE_TABLE);
  const done = new Set((await pool.query<{ name: string }>(`SELECT name FROM ${TABLE}`)).rows.map((r) => r.name));
  for (const file of files.filter((f) => !done.has(f))) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(`INSERT INTO ${TABLE} (name, applied_at) VALUES ($1, $2)`, [file, new Date().toISOString()]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed and was rolled back: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      client.release();
    }
    applied.push(file);
  }
  return applied;
}
