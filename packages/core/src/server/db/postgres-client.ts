/**
 * @module db/postgres-client.ts
 * @description PostgreSQL + Drizzle ORM (`node-postgres`) adapter for larger
 * multi-instance Mayo deployments, including `tsvector` full-text search parity.
 */

import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as pgSchema from './pg-schema.js';
import { getEnvConfig } from '../config/env.js';
import { readPoolSettings } from './pool-settings.js';
import { instrumentSlowQueries, logSlowQuery, readSlowQueryMs } from './slow-query-log.js';

export type MayoPgDB = NodePgDatabase<typeof pgSchema>;

export interface PgPoolLike {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  end: () => Promise<void>;
}

export interface PostgresDatabaseConnection {
  db: MayoPgDB;
  pool: PgPoolLike;
  healthCheck: () => Promise<boolean>;
  searchPostsTsvector: (
    queryText: string,
    limit?: number
  ) => Promise<Array<{ id: string; title: string; slug: string; excerpt: string | null; bodyText: string }>>;
  close: () => Promise<void>;
}

export function validatePostgresUrl(databaseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  return parsed;
}

export function createPostgresDatabase(
  databaseUrl: string,
  poolFactory?: (config: PoolConfig) => PgPoolLike,
  env: Record<string, string | undefined> = process.env
): PostgresDatabaseConnection {
  validatePostgresUrl(databaseUrl);
  const settings = readPoolSettings(env);

  const poolConfig: PoolConfig = {
    connectionString: databaseUrl,
    max: settings.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: settings.connectTimeoutMs,
  };
  if (settings.statementTimeoutMs > 0) poolConfig.statement_timeout = settings.statementTimeoutMs;
  if (settings.ssl !== undefined) poolConfig.ssl = settings.ssl;

  const pool: PgPoolLike = poolFactory ? poolFactory(poolConfig) : new Pool(poolConfig);
  // Hosted databases close idle connections. Without a listener that ends the whole process; the pool opens a new one.
  if (pool instanceof Pool) pool.on('error', (err) => console.error('[db] idle connection closed:', err.message));
  readSlowQueryMs(env); // a wrong value fails here, at startup, not on the first query
  instrumentSlowQueries(pool, () => (env === process.env ? getEnvConfig().DATABASE_LOG_SLOW_MS : readSlowQueryMs(env)), logSlowQuery);
  const db = drizzle(pool as unknown as Pool, { schema: pgSchema });

  return {
    db,
    pool,
    healthCheck: async () => {
      const res = await pool.query('SELECT 1 AS ok');
      return res.rows.length > 0;
    },
    searchPostsTsvector: async (queryText: string, limit: number = 20) => {
      const clean = queryText.trim();
      if (!clean) return [];
      const safeLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
      // Title, excerpt and body text, the title weighted highest: `mayo_post_search_doc` (pg migration 0015) is the same
      // expression as the partial GIN index `idx_posts_search`, so the condition below must stay as it is there.
      // published_at is a text ISO stamp: compare it with a text stamp, never now()
      // (text <= timestamptz has no operator and search answered 500).
      const res = await pool.query(
        `SELECT id, title, slug, excerpt, left(mayo_blocks_text(content_blocks), 20000) AS body_text
         FROM posts
         WHERE status = 'published' AND visibility = 'public' AND (published_at IS NULL OR published_at <= $2)
           AND mayo_post_search_doc(title, excerpt, content_blocks) @@ plainto_tsquery('english', $1)
         ORDER BY ts_rank(mayo_post_search_doc(title, excerpt, content_blocks), plainto_tsquery('english', $1)) DESC
         LIMIT $3`,
        [clean, new Date().toISOString(), safeLimit]
      );
      return res.rows.map((r) => ({
        id: String(r.id ?? ''),
        title: String(r.title ?? ''),
        slug: String(r.slug ?? ''),
        excerpt: r.excerpt == null ? null : String(r.excerpt),
        bodyText: String(r.body_text ?? ''),
      }));
    },
    close: async () => {
      await pool.end();
    },
  };
}
