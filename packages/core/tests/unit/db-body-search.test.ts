/**
 * TASKS R7: the post body is searchable on PostgreSQL and MySQL / MariaDB too (SQLite FTS always searched it).
 * The live check runs in the DB suites (tests/integration/revision-restore-cache.test.ts); this one pins the migrations.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const db = join(process.cwd(), 'src', 'server', 'db');
const read = (...parts: string[]) => readFileSync(join(db, ...parts), 'utf8');
const tags = (folder: string) =>
  (JSON.parse(read(folder, 'meta', '_journal.json')) as { entries: Array<{ tag: string; when: number }> }).entries;

describe('post body search on PostgreSQL and MySQL', () => {
  it('PostgreSQL: a migration adds mayo_blocks_text, which never fails on bad JSON, and search uses it', () => {
    const sql = read('pg-migrations', '0005_post_body_search.sql');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION "mayo_blocks_text"(blocks text)');
    expect(sql).toContain("'strict $.**.text'");
    expect(sql).toMatch(/EXCEPTION WHEN others THEN\s+RETURN '';/);
    expect(sql).toContain('IMMUTABLE');
    expect(tags('pg-migrations').map((e) => e.tag)).toContain('0005_post_body_search');
    expect(read('pg-migrations', '0015_post_search_index.sql')).toContain('mayo_blocks_text(blocks)');
    expect(read('postgres-client.ts')).toContain('mayo_post_search_doc(title, excerpt, content_blocks)');
  });

  it('MySQL: a generated content_text column (NULL on bad JSON) is in the FULLTEXT index search uses', () => {
    const sql = read('mysql-migrations', '0003_post_body_search.sql');
    expect(sql).toContain('ADD COLUMN `content_text` longtext GENERATED ALWAYS AS (IF(JSON_VALID(`content_blocks`)');
    expect(sql).toContain("'$**.text'");
    expect(sql).toContain('STORED');
    expect(sql).toContain('CREATE FULLTEXT INDEX `ft_posts_search` ON `posts` (`title`,`excerpt`,`content_text`)');
    expect(tags('mysql-migrations').map((e) => e.tag)).toContain('0003_post_body_search');
    expect(read('mysql-client.ts')).toContain('MATCH(title, excerpt, content_text) AGAINST');
  });

  it('the new migrations run after the ones before them (drizzle applies only newer timestamps)', () => {
    for (const folder of ['pg-migrations', 'mysql-migrations']) {
      const when = tags(folder).map((e) => e.when);
      expect([...when].sort((a, b) => a - b)).toEqual(when);
      expect(when.at(-1)!).toBeGreaterThan(when.at(-2)!);
    }
  });
});
