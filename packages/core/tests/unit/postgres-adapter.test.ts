import { describe, expect, it } from 'vitest';
import { detectDatabaseDialect } from '../../src/server/db/client.js';
import * as pgSchema from '../../src/server/db/pg-schema.js';
import {
  createPostgresDatabase,
  validatePostgresUrl,
} from '../../src/server/db/postgres-client.js';

describe('Feature 9: PostgreSQL Adapter for Larger Installations', () => {
  it('detects database dialect from DATABASE_CLIENT and DATABASE_URL', () => {
    expect(detectDatabaseDialect({})).toBe('sqlite');
    expect(detectDatabaseDialect({ DATABASE_CLIENT: 'postgres' })).toBe('postgres');
    expect(detectDatabaseDialect({ DATABASE_URL: 'postgresql://user:pass@db.example:5432/mayo' })).toBe(
      'postgres'
    );
  });

  it('validates PostgreSQL connection URLs and rejects invalid schemes', () => {
    expect(validatePostgresUrl('postgresql://postgres:secret@localhost:5432/mayo').hostname).toBe(
      'localhost'
    );
    expect(() => validatePostgresUrl('mysql://localhost/mayo')).toThrow('postgres://');
    expect(() => validatePostgresUrl('not-a-url')).toThrow('not a valid PostgreSQL');
  });

  it('exports all 26 PostgreSQL Drizzle tables in pg-schema.ts', () => {
    const tableExports = Object.keys(pgSchema).filter((k) => k.startsWith('pg'));
    expect(tableExports.length).toBeGreaterThanOrEqual(26);
    expect(pgSchema.pgPosts).toBeDefined();
    expect(pgSchema.pgBackgroundJobs).toBeDefined();
    expect(pgSchema.pgWebhooks).toBeDefined();
  });

  it('runs healthCheck, parameterized tsvector search, and pool close via createPostgresDatabase', async () => {
    const queries: Array<{ text: string; params?: unknown[] }> = [];
    let ended = false;

    const conn = createPostgresDatabase('postgresql://user:pass@db.example:5432/mayo', () => ({
      query: async (text, params) => {
        queries.push({ text, params });
        if (text.startsWith('SELECT 1')) {
          return { rows: [{ ok: 1 }] };
        }
        return {
          rows: [{ id: 'p-1', title: 'Postgres Scaling', slug: 'postgres-scaling', excerpt: null, body_text: 'Scaling notes' }],
        };
      },
      end: async () => {
        ended = true;
      },
    }));

    expect(await conn.healthCheck()).toBe(true);
    const hits = await conn.searchPostsTsvector('postgres scaling', 10);
    expect(hits).toEqual([
      { id: 'p-1', title: 'Postgres Scaling', slug: 'postgres-scaling', excerpt: null, bodyText: 'Scaling notes' },
    ]);
    expect(queries[1]?.text).toContain('plainto_tsquery');
    expect(queries[1]?.text).toContain('mayo_post_search_doc(title, excerpt, content_blocks)'); // the body is searched too
    // published_at is text: a text ISO stamp is compared, never now() (text <= timestamptz errors).
    expect(queries[1]?.text).toContain('published_at <= $2');
    expect(queries[1]?.text).not.toContain('now()');
    expect(queries[1]?.params?.[0]).toBe('postgres scaling');
    expect(queries[1]?.params?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(queries[1]?.params?.[2]).toBe(10);
    expect(await conn.searchPostsTsvector('   ')).toEqual([]);

    await conn.close();
    expect(ended).toBe(true);
  });
});
