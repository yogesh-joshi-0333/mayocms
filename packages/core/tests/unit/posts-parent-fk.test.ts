import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

// Task 61: posts.parent_id is a foreign key (0032). The PG/MySQL halves are
// proved by the database CI jobs; this covers the SQLite table rebuild.
describe.skipIf(!onSqlite)('posts.parent_id foreign key (0032)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-parent-fk-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('cleans orphan and self parents, keeps the posts and their terms, then enforces the key', () => {
    // A database as the previous version left it: every migration before 0032.
    const before = join(dir, 'before');
    cpSync(MIGRATIONS, before, { recursive: true });
    const journalPath = join(before, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: Array<{ tag: string }> };
    const cut = journal.entries.findIndex((entry) => entry.tag.startsWith('0032_'));
    expect(cut, 'the 0032 migration must be in the journal').toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, cut);
    writeFileSync(journalPath, JSON.stringify(journal));

    const conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, before);
    const raw = requireSqlite(conn);
    raw.exec("INSERT INTO roles (id, name) VALUES ('admin', 'Admin')");
    raw.exec("INSERT INTO users (id, username, email, password_hash, display_name, role_id) VALUES ('u1', 'a', 'a@example.com', 'x', 'A', 'admin')");
    raw.exec("INSERT INTO custom_post_types (id, slug, singular_name, plural_name) VALUES ('c1', 'post', 'Post', 'Posts')");
    raw.exec("INSERT INTO taxonomies (id, slug, name) VALUES ('t1', 'category', 'Category')");
    raw.exec("INSERT INTO terms (id, taxonomy_slug, name, slug) VALUES ('term1', 'category', 'News', 'news')");
    const insert = raw.prepare(
      "INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id, parent_id) VALUES (?, 'post', ?, ?, '[]', 'u1', ?)"
    );
    insert.run('child', 'Child', 'child', 'parent'); // child before parent on purpose
    insert.run('parent', 'Parent', 'parent', null);
    insert.run('orphan', 'Orphan', 'orphan', 'gone');
    insert.run('selfp', 'Self', 'selfp', 'selfp');
    raw.exec("INSERT INTO post_terms (post_id, term_id) VALUES ('child', 'term1')");

    runMigrations(conn.db, MIGRATIONS);

    const rows = raw.prepare('SELECT id, parent_id FROM posts ORDER BY id').all() as Array<{ id: string; parent_id: string | null }>;
    expect(rows).toEqual([
      { id: 'child', parent_id: 'parent' },
      { id: 'orphan', parent_id: null },
      { id: 'parent', parent_id: null },
      { id: 'selfp', parent_id: null },
    ]);
    // The rebuild must not cascade into the child tables.
    expect(raw.prepare('SELECT post_id, term_id FROM post_terms').all()).toEqual([{ post_id: 'child', term_id: 'term1' }]);
    const fk = (raw.prepare("PRAGMA foreign_key_list('posts')").all() as Array<{ from: string; table: string; on_delete: string }>)
      .find((row) => row.from === 'parent_id');
    expect(fk).toMatchObject({ table: 'posts', on_delete: 'SET NULL' });
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(raw.pragma('foreign_keys', { simple: true })).toBe(1);

    // A dangling parent is now refused by the database itself...
    expect(() => insert.run('bad', 'Bad', 'bad', 'nope')).toThrow(/FOREIGN KEY/);
    // ...and a raw delete of a parent clears the link instead of dangling.
    raw.exec("DELETE FROM posts WHERE id = 'parent'");
    expect(raw.prepare("SELECT parent_id FROM posts WHERE id = 'child'").get()).toEqual({ parent_id: null });
    conn.close();
  });
});
