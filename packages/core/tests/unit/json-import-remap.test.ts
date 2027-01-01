import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importJsonExport, withoutPostPasswords } from '../../src/server/services/importer/wxr-importer.js';
import { onSqlite } from '../helpers/dialect.js';

// Scan A9: a Mayo JSON export imported into another site must not stop half-way. The other site's
// internal numbers (wp_id) collide, and parent links point at ids of the old site.
const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

function post(id: string, slug: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    postTypeSlug: 'page',
    title: slug,
    slug,
    contentBlocks: '{"type":"doc","content":[]}',
    authorId: 'old-author',
    status: 'published',
    ...extra,
  };
}

describe.skipIf(!onSqlite)('Mayo JSON import (scan A9)', () => {
  let dir: string;
  let conn: DatabaseConnection;
  let raw: ReturnType<typeof requireSqlite>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-json-import-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    raw = requireSqlite(conn);
    raw.prepare("INSERT INTO roles (id, name) VALUES ('admin', 'Admin')").run();
    raw.prepare("INSERT INTO users (id, username, email, password_hash, display_name, role_id) VALUES ('u1', 'admin', 'a@example.com', 'x', 'Admin', 'admin')").run();
    raw.prepare("INSERT INTO custom_post_types (id, slug, singular_name, plural_name) VALUES ('cpt-page', 'page', 'Page', 'Pages')").run();
    raw.prepare("INSERT INTO taxonomies (id, slug, name, hierarchical) VALUES ('tax-cat', 'category', 'Categories', 1)").run();
    // This site already has content with the internal numbers 1 and 2.
    raw.prepare("INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id) VALUES ('here-1', 'page', 'Here', 'here', '{}', 'u1')").run();
    raw.prepare("INSERT INTO terms (id, taxonomy_slug, name, slug) VALUES ('here-t', 'category', 'Here', 'here-cat')").run();
  });

  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('imports content whose internal numbers this site already uses, and links children to the new parents', async () => {
    const bundle = {
      data: {
        terms: [
          { id: 'old-t1', wpId: 1, taxonomySlug: 'category', name: 'News', slug: 'news' },
          { id: 'old-t2', wpId: 2, taxonomySlug: 'category', name: 'Local', slug: 'local', parentId: 'old-t1' },
          { id: 'old-t3', wpId: 3, taxonomySlug: 'category', name: 'Sub', slug: 'sub', parentId: 'old-here' },
        ],
        posts: [
          post('old-child', 'child', { wpId: 2, parentId: 'old-parent' }),
          post('old-parent', 'parent', { wpId: 1 }),
          post('old-orphan', 'orphan', { wpId: 3, parentId: 'not-in-file' }),
        ],
      },
    };

    const report = await importJsonExport(conn.db, JSON.stringify(bundle), 'u1');
    expect(report.errors).toEqual([]);
    expect(report.importedPages).toBe(3);
    expect(report.importedTerms).toBe(3);

    const rows = raw.prepare("SELECT id, slug, parent_id, wp_id FROM posts WHERE slug IN ('child', 'parent', 'orphan')").all() as Array<{ id: string; slug: string; parent_id: string | null; wp_id: number }>;
    const bySlug = Object.fromEntries(rows.map((r) => [r.slug, r]));
    expect(bySlug.parent!.id).not.toBe('old-parent');
    expect(bySlug.child!.parent_id).toBe(bySlug.parent!.id);
    expect(bySlug.orphan!.parent_id).toBeNull();
    expect(new Set(rows.map((r) => r.wp_id)).size).toBe(3);
    expect(rows.every((r) => r.wp_id > 1)).toBe(true);

    const termRows = raw.prepare("SELECT id, slug, parent_id FROM terms WHERE slug IN ('news', 'local', 'sub')").all() as Array<{ id: string; slug: string; parent_id: string | null }>;
    const term = Object.fromEntries(termRows.map((r) => [r.slug, r]));
    expect(term.local!.parent_id).toBe(term.news!.id);
    expect(term.sub!.parent_id).toBeNull();
  });

  it('links to a parent that already exists on this site under the same address', async () => {
    const bundle = {
      data: {
        posts: [post('old-here', 'here', { wpId: 9 }), post('old-kid', 'kid', { wpId: 10, parentId: 'old-here' })],
      },
    };
    const report = await importJsonExport(conn.db, JSON.stringify(bundle), 'u1');
    expect(report.skipped).toBe(1);
    // U37: the report says why it was skipped, not only how many.
    expect(report.skippedTypes).toEqual({ 'already-imported': 1 });
    const kid = raw.prepare("SELECT parent_id FROM posts WHERE slug = 'kid'").get() as { parent_id: string };
    expect(kid.parent_id).toBe('here-1');
  });

  it('checks every post of the file, and keeps a password only on a password post', async () => {
    const bad = { data: { posts: [post('old-a', 'ok-one'), post('old-b', 'bad-one', { status: 'launched' })] } };
    await expect(importJsonExport(conn.db, JSON.stringify(bad), 'u1')).rejects.toThrow(/Post 2 of the file is not valid/);
    expect((raw.prepare("SELECT COUNT(*) AS n FROM posts WHERE slug IN ('ok-one', 'bad-one')").get() as { n: number }).n).toBe(0);

    const noPassword = { data: { posts: [post('old-c', 'locked', { visibility: 'password' })] } };
    // The export leaves the password hashes out: such a post comes in private (members only), never public.
    await importJsonExport(conn.db, JSON.stringify(noPassword), 'u1');
    expect((raw.prepare("SELECT visibility AS v, post_password_hash AS h FROM posts WHERE slug = 'locked'").get() as { v: string; h: string | null })).toEqual({ v: 'members', h: null });

    const stray = { data: { posts: [post('old-d', 'plain', { postPasswordHash: 'left-over' }), post('old-e', 'secret', { visibility: 'password', postPasswordHash: 'kept' })] } };
    await importJsonExport(conn.db, JSON.stringify(stray), 'u1');
    const hash = (slug: string) => (raw.prepare('SELECT post_password_hash AS h FROM posts WHERE slug = ?').get(slug) as { h: string | null }).h;
    expect(hash('plain')).toBeNull();
    expect(hash('secret')).toBe('kept');
  });

  it('the export leaves out the password hash of a post', () => {
    const rows = [{ id: 'a', visibility: 'password', postPasswordHash: 'argon-hash', title: 't' }, { id: 'b', visibility: 'public', postPasswordHash: null, title: 'u' }];
    const out = withoutPostPasswords(rows);
    expect(JSON.stringify(out)).not.toContain('argon-hash');
    expect(out.map((r) => r.visibility)).toEqual(['password', 'public']);
    expect(out[0]).not.toHaveProperty('postPasswordHash');
  });

  it('writes nothing when one item cannot be imported', async () => {
    const bundle = {
      data: {
        terms: [{ id: 'old-t9', taxonomySlug: 'category', name: 'Kept?', slug: 'kept' }],
        posts: [post('old-a', 'first'), post('old-b', 'second', { postTypeSlug: 'no-such-type' })],
      },
    };
    await expect(importJsonExport(conn.db, JSON.stringify(bundle), 'u1')).rejects.toThrow();
    const count = raw.prepare("SELECT COUNT(*) AS n FROM posts WHERE slug IN ('first', 'second')").get() as { n: number };
    expect(count.n).toBe(0);
    const terms = raw.prepare("SELECT COUNT(*) AS n FROM terms WHERE slug = 'kept'").get() as { n: number };
    expect(terms.n).toBe(0);
  });
});
