/**
 * @module db/postgres-client.ts
 * @description PostgreSQL + Drizzle ORM (`node-postgres`) adapter for larger
 * multi-instance Mayo deployments, including `tsvector` full-text search parity.
 */

import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as pgSchema from './pg-schema.js';

export type MayoPgDB = NodePgDatabase<typeof pgSchema>;

export interface PgPoolLike {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  end: () => Promise<void>;
}

export interface PostgresDatabaseConnection {
  db: MayoPgDB;
  pool: PgPoolLike;
  healthCheck: () => Promise<boolean>;
  searchPostsTsvector: (queryText: string, limit?: number) => Promise<Array<{ id: string; title: string; slug: string }>>;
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
  poolFactory?: (config: PoolConfig) => PgPoolLike
): PostgresDatabaseConnection {
  validatePostgresUrl(databaseUrl);

  const poolConfig: PoolConfig = {
    connectionString: databaseUrl,
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };

  const pool: PgPoolLike = poolFactory ? poolFactory(poolConfig) : new Pool(poolConfig);
  // Hosted databases close idle connections. Without a listener that ends the whole process; the pool opens a new one.
  if (pool instanceof Pool) pool.on('error', (err) => console.error('[db] idle connection closed:', err.message));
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
      const safeLimit = Math.min(100, Math.max(1, limit));
      // Title, excerpt and body text (mayo_blocks_text, pg migration 0005), the title weighted highest.
      const res = await pool.query(
        `SELECT id, title, slug
         FROM (
           SELECT id, title, slug,
             setweight(to_tsvector('english', coalesce(title, '')), 'A')
               || setweight(to_tsvector('english', coalesce(excerpt, '')), 'B')
               || setweight(to_tsvector('english', mayo_blocks_text(content_blocks)), 'C') AS doc
           FROM posts
           WHERE status = 'published' AND visibility = 'public'
         ) p, plainto_tsquery('english', $1) q
         WHERE p.doc @@ q
         ORDER BY ts_rank(p.doc, q) DESC
         LIMIT $2`,
        [clean, safeLimit]
      );
      return res.rows.map((r) => ({
        id: String(r.id ?? ''),
        title: String(r.title ?? ''),
        slug: String(r.slug ?? ''),
      }));
    },
    close: async () => {
      await pool.end();
    },
  };
}
