/**
 * @module services/db/site-seeders.ts
 * @description The site developer's own sample-data files (`<site>/seeders/*.sql`, made by
 * `mayo make:seed`). `mayo db:seed` runs them in file-name order, each in one transaction. They are
 * not recorded: a seeder may be run again, so write it to cope with that (for example delete its
 * own rows first). Never run on a live site unless the owner adds `--force`.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createConnection } from 'mysql2/promise';
import type { Pool } from 'pg';
import type { DatabaseConnection } from '../../db/client.js';

/** Names of the `.sql` files in `seedersDir`, sorted. `only` picks one (with or without `.sql`). */
export function listSiteSeeders(seedersDir: string, only?: string): string[] {
  const files = existsSync(seedersDir) ? readdirSync(seedersDir).filter((f) => f.endsWith('.sql')).sort() : [];
  if (!only) return files;
  const wanted = only.endsWith('.sql') ? only : `${only}.sql`;
  const match = files.filter((f) => f === wanted || f.replace(/^\d+_/, '') === wanted);
  if (match.length === 0) throw new Error(`No seeder named '${only}' in ${seedersDir}.`);
  return match;
}

/** Runs the seeders; returns the names it ran. Stops at the first failure, which is rolled back. */
export async function runSiteSeeders(connection: DatabaseConnection, seedersDir: string, only?: string): Promise<string[]> {
  const files = listSiteSeeders(seedersDir, only);
  const ran: string[] = [];
  const fail = (file: string, err: unknown): never => {
    throw new Error(`Seeder ${file} failed and was rolled back: ${err instanceof Error ? err.message : String(err)}`);
  };

  if (connection.sqlite) {
    const sqlite = connection.sqlite;
    for (const file of files) {
      const sql = readFileSync(join(seedersDir, file), 'utf8');
      try {
        sqlite.transaction(() => {
          sqlite.exec(sql);
        })();
      } catch (err) {
        fail(file, err);
      }
      ran.push(file);
    }
    return ran;
  }

  if (connection.mysql) {
    // Own connection: a file may hold several statements. MySQL commits DDL at once; data changes roll back.
    const client = await createConnection({ uri: connection.mysql.url, multipleStatements: true, charset: 'utf8mb4' });
    try {
      for (const file of files) {
        const sql = readFileSync(join(seedersDir, file), 'utf8');
        try {
          await client.query('START TRANSACTION');
          await client.query(sql);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          fail(file, err);
        }
        ran.push(file);
      }
    } finally {
      await client.end();
    }
    return ran;
  }

  const pool = connection.postgres!.pool as unknown as Pool;
  for (const file of files) {
    const sql = readFileSync(join(seedersDir, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      fail(file, err);
    } finally {
      client.release();
    }
    ran.push(file);
  }
  return ran;
}
