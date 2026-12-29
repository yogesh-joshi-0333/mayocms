/**
 * PERF / DB-012: PostgreSQL search reads a GIN index instead of building a tsvector for every post on each search.
 * The live check runs in the PostgreSQL suite; this one pins the migration and that the query uses the same expression.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const db = join(process.cwd(), 'src', 'server', 'db');
const read = (...parts: string[]) => readFileSync(join(db, ...parts), 'utf8');
const MIGRATION = '0015_post_search_index.sql';

describe('PostgreSQL search index', () => {
  it('a migration adds an immutable search document function and a partial GIN index on it', () => {
    const sql = read('pg-migrations', MIGRATION);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "mayo_post_search_doc"(title text, excerpt text, blocks text)');
    expect(sql).toContain('RETURNS tsvector');
    expect(sql).toContain('IMMUTABLE');
    expect(sql).toContain("to_tsvector('english'");
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS "idx_posts_search" ON "posts" USING gin \(mayo_post_search_doc\(title, excerpt, content_blocks\)\)\s+WHERE status = 'published' AND visibility = 'public'/);
  });

  it('the migration is in the journal, in time order, and locked', () => {
    const journal = JSON.parse(read('pg-migrations', 'meta', '_journal.json')) as { entries: Array<{ tag: string; when: number }> };
    const index = journal.entries.findIndex((entry) => entry.tag === '0015_post_search_index');
    expect(index).toBeGreaterThan(0);
    expect(journal.entries[index]!.when).toBeGreaterThan(journal.entries[index - 1]!.when);
    const lock = JSON.parse(read('pg-migrations', 'migrations.lock.json')) as Record<string, string>;
    expect(lock[MIGRATION]).toBe(createHash('sha256').update(readFileSync(join(db, 'pg-migrations', MIGRATION))).digest('hex'));
  });

  it('the search query uses the indexed function with the same condition, and no longer builds the vector itself', () => {
    const src = read('postgres-client.ts');
    expect(src).toContain('mayo_post_search_doc(title, excerpt, content_blocks)');
    expect(src).toContain("WHERE status = 'published' AND visibility = 'public'");
    expect(src).not.toContain("setweight(to_tsvector('english', coalesce(title");
  });
});
