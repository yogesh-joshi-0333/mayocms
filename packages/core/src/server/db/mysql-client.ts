/**
 * @module db/mysql-client.ts
 * @description MySQL 8.0+ / MariaDB 10.6+ + Drizzle ORM (`mysql2`) adapter (`DATABASE_CLIENT=mysql`),
 * including FULLTEXT search parity with SQLite FTS5 and PostgreSQL `tsvector`.
 */

import { createPool, type Pool, type PoolOptions } from 'mysql2/promise';
import { getTableColumns, sql, type SQL } from 'drizzle-orm';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { MySqlInsertBase, type MySqlTable } from 'drizzle-orm/mysql-core';
import * as mysqlSchema from './mysql-schema.js';
import { getEnvConfig } from '../config/env.js';
import { readPoolSettings } from './pool-settings.js';
import { instrumentSlowQueries, logSlowQuery, readSlowQueryMs } from './slow-query-log.js';

export type MayoMysqlDB = MySql2Database<typeof mysqlSchema>;

export interface MysqlDatabaseConnection {
  db: MayoMysqlDB;
  pool: Pool;
  /** Connection URL (mariadb:// normalised to mysql://), for one-off connections such as site migrations. */
  url: string;
  searchPostsFulltext: (
    queryText: string,
    limit?: number
  ) => Promise<Array<{ id: string; title: string; slug: string; excerpt: string | null; bodyText: string | null }>>;
  close: () => Promise<void>;
}

export function validateMysqlUrl(databaseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid MySQL connection URL.');
  }
  if (!['mysql:', 'mariadb:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use the mysql:// or mariadb:// scheme.');
  }
  if (parsed.pathname.length < 2) {
    throw new Error('DATABASE_URL must name a database, e.g. mysql://user:pass@host:3306/mayo.');
  }
  return parsed;
}

/*
 * Services are written against the SQLite/PostgreSQL insert API (`onConflictDoNothing`,
 * `onConflictDoUpdate`). MySQL only has ON DUPLICATE KEY UPDATE, so map both onto it here
 * once instead of branching in every service. Unlike ON CONFLICT (target), it fires on any
 * unique key; Mayo's upserts only target tables whose conflicts are on that key.
 */
type InsertWithUpsert = {
  config: { table: MySqlTable };
  onDuplicateKeyUpdate: (c: { set: Record<string, unknown> }) => unknown;
};
const insertProto = MySqlInsertBase.prototype as unknown as Record<string, unknown>;
if (!insertProto.onConflictDoNothing) {
  insertProto.onConflictDoNothing = function (this: InsertWithUpsert) {
    // "col = col" keeps the existing row unchanged (INSERT IGNORE would also hide other errors).
    const [key, column] = Object.entries(getTableColumns(this.config.table))[0]!;
    return this.onDuplicateKeyUpdate({ set: { [key]: sql`${column}` } });
  };
  insertProto.onConflictDoUpdate = function (
    this: InsertWithUpsert,
    config: { set: Record<string, unknown>; where?: SQL; setWhere?: SQL; targetWhere?: SQL }
  ) {
    if (config.where || config.setWhere || config.targetWhere) {
      throw new Error('onConflictDoUpdate with a WHERE clause is not supported on MySQL.');
    }
    return this.onDuplicateKeyUpdate({ set: config.set });
  };
}

export function createMysqlDatabase(
  databaseUrl: string,
  env: Record<string, string | undefined> = process.env
): MysqlDatabaseConnection {
  validateMysqlUrl(databaseUrl);
  const settings = readPoolSettings(env);

  const url = databaseUrl.replace(/^mariadb:/i, 'mysql:');
  const options: PoolOptions = {
    uri: url,
    connectionLimit: settings.max,
    connectTimeout: settings.connectTimeoutMs,
    charset: 'utf8mb4',
  };
  if (settings.ssl !== undefined) options.ssl = settings.ssl === false ? undefined : settings.ssl;
  const pool = createPool(options);
  readSlowQueryMs(env); // a wrong value fails here, at startup, not on the first query
  instrumentSlowQueries(pool, () => (env === process.env ? getEnvConfig().DATABASE_LOG_SLOW_MS : readSlowQueryMs(env)), logSlowQuery);
  const db = drizzle(pool, { schema: mysqlSchema, mode: 'default' });

  return {
    db,
    pool,
    url,
    searchPostsFulltext: async (queryText: string, limit: number = 20) => {
      const clean = queryText.trim();
      if (!clean) return [];
      const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
      // Same rules as the other engines: published + public only (members-only posts never match). content_text is
      // the body text (generated column, mysql migration 0003).
      // published_at is a varchar ISO stamp: compare it with a text stamp, never
      // UTC_TIMESTAMP() (MariaDB converts the ISO text to a datetime unreliably,
      // the comparison came out false and search answered empty).
      const [rows] = await pool.query(
        `SELECT id, title, slug, excerpt, LEFT(content_text, 20000) AS content_text
         FROM posts
         WHERE status = 'published'
           AND visibility = 'public'
           AND (published_at IS NULL OR published_at <= ?)
           AND MATCH(title, excerpt, content_text) AGAINST (? IN NATURAL LANGUAGE MODE)
         ORDER BY MATCH(title, excerpt, content_text) AGAINST (? IN NATURAL LANGUAGE MODE) DESC
         LIMIT ${safeLimit}`,
        [new Date().toISOString(), clean, clean]
      );
      return (rows as Array<Record<string, unknown>>).map((r) => ({
        id: String(r.id ?? ''),
        title: String(r.title ?? ''),
        slug: String(r.slug ?? ''),
        excerpt: r.excerpt == null ? null : String(r.excerpt),
        bodyText: r.content_text == null ? null : String(r.content_text),
      }));
    },
    close: async () => {
      await pool.end();
    },
  };
}
