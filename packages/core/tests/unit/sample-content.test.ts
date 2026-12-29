import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { addSampleContent, parseSampleContent, planSampleContent, removeSampleContent, sampleContentZipEntry } from '../../src/server/services/themes/sample-content.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

const FILE = JSON.stringify({
  version: 1,
  terms: [{ taxonomy: 'category', name: 'News', slug: 'news' }],
  posts: [
    { type: 'page', slug: 'about-sample', title: 'About', content: doc('About us') },
    { type: 'post', slug: 'hello-sample', title: 'Hello', content: doc('Hi'), terms: ['category:news'] },
  ],
});

describe('parseSampleContent', () => {
  it('accepts a good file', () => {
    expect(parseSampleContent(FILE).posts).toHaveLength(2);
  });
  it('refuses text that is not JSON, a wrong version and an unknown term', () => {
    expect(() => parseSampleContent('{')).toThrow(/not valid JSON/);
    expect(() => parseSampleContent('{"version":2}')).toThrow(/not valid/);
    const bad = JSON.stringify({ version: 1, posts: [{ type: 'post', slug: 'a', title: 'A', content: doc('x'), terms: ['category:nope'] }] });
    expect(() => parseSampleContent(bad)).toThrow(/unknown term/);
  });
  it('refuses a content that is not a document and addresses with odd characters', () => {
    const noDoc = JSON.stringify({ version: 1, posts: [{ type: 'post', slug: 'a', title: 'A', content: { type: 'x' } }] });
    expect(() => parseSampleContent(noDoc)).toThrow(/not valid/);
    const oddSlug = JSON.stringify({ version: 1, posts: [{ type: 'post', slug: '../a', title: 'A', content: doc('x') }] });
    expect(() => parseSampleContent(oddSlug)).toThrow(/not valid/);
  });
});

describe('parseSampleContent limits', () => {
  it('refuses the same post, page or term twice (tag and post_tag are the same term)', () => {
    const dupPost = JSON.stringify({ version: 1, posts: [
      { type: 'post', slug: 'a', title: 'A', content: doc('x') },
      { type: 'post', slug: 'a', title: 'A again', content: doc('y') },
    ] });
    expect(() => parseSampleContent(dupPost)).toThrow(/twice/);
    const dupTerm = JSON.stringify({ version: 1, terms: [
      { taxonomy: 'tag', name: 'Guides', slug: 'guides' },
      { taxonomy: 'post_tag', name: 'Guides', slug: 'guides' },
    ] });
    expect(() => parseSampleContent(dupTerm)).toThrow(/twice/);
  });

  it('refuses content nested so deep that rendering it could exhaust the stack', () => {
    let node: Record<string, unknown> = { type: 'text', text: 'x' };
    for (let i = 0; i < 200; i++) node = { type: 'paragraph', content: [node] };
    const deep = JSON.stringify({ version: 1, posts: [{ type: 'post', slug: 'a', title: 'A', content: { type: 'doc', content: [node] } }] });
    expect(() => parseSampleContent(deep)).toThrow(/nested|too large/);
  });

  it('gives theme:build a validated sample-content.json entry, or none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-sample-zip-'));
    try {
      expect(sampleContentZipEntry(dir, 'loom')).toBeNull();
      writeFileSync(join(dir, 'sample-content.json'), FILE);
      expect(sampleContentZipEntry(dir, 'loom')).toEqual({ name: 'loom/sample-content.json', data: Buffer.from(FILE) });
      writeFileSync(join(dir, 'sample-content.json'), '{"version":2}');
      expect(() => sampleContentZipEntry(dir, 'loom')).toThrow(/not valid/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!onSqlite)('sample content add and remove', () => {
  let dir: string;
  let conn: DatabaseConnection;
  let raw: ReturnType<typeof requireSqlite>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-sample-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    raw = requireSqlite(conn);
    raw.prepare("INSERT INTO roles (id, name) VALUES ('admin', 'Admin')").run();
    raw.prepare("INSERT INTO users (id, username, email, password_hash, display_name, role_id) VALUES ('u1', 'admin', 'a@example.com', 'x', 'Admin', 'admin')").run();
    raw.prepare("INSERT INTO custom_post_types (id, slug, singular_name, plural_name) VALUES ('cpt-page', 'page', 'Page', 'Pages')").run();
    raw.prepare("INSERT INTO custom_post_types (id, slug, singular_name, plural_name) VALUES ('cpt-post', 'post', 'Post', 'Posts')").run();
    raw.prepare("INSERT INTO taxonomies (id, slug, name, hierarchical) VALUES ('tax-cat', 'category', 'Categories', 1)").run();
    raw.prepare("INSERT INTO taxonomies (id, slug, name, hierarchical) VALUES ('tax-tag', 'post_tag', 'Tags', 0)").run();
  });

  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const count = (table: string) => (raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  it('shows the plan without writing, then adds once and a second time adds nothing', async () => {
    const sample = parseSampleContent(FILE);
    expect(await planSampleContent(conn.db, sample)).toMatchObject({ addPages: 1, addPosts: 1, addTerms: 1, skipped: [] });
    expect(count('posts')).toBe(0);

    await addSampleContent(conn.db, 'verbena', sample, 'u1');
    expect(count('posts')).toBe(2);
    expect(count('terms')).toBe(1);
    expect(count('post_terms')).toBe(1);

    const again = await addSampleContent(conn.db, 'verbena', sample, 'u1');
    expect(again.skipped).toHaveLength(3);
    expect(count('posts')).toBe(2);
    expect(count('terms')).toBe(1);
  });

  it('never overwrites a page the site already has', async () => {
    raw.prepare("INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id) VALUES ('mine', 'page', 'My about', 'about-sample', '{}', 'u1')").run();
    const plan = await addSampleContent(conn.db, 'verbena', parseSampleContent(FILE), 'u1');
    expect(plan.skipped).toContain('page:about-sample');
    expect((raw.prepare("SELECT title FROM posts WHERE id = 'mine'").get() as { title: string }).title).toBe('My about');
    expect(count('posts')).toBe(2);
  });

  it('removes only what was added and not edited since; an edited post and a used term stay', async () => {
    await addSampleContent(conn.db, 'verbena', parseSampleContent(FILE), 'u1');
    raw.prepare("UPDATE posts SET title = 'My own title', updated_at = '2099-01-01T00:00:00.000Z' WHERE slug = 'hello-sample'").run();
    raw.prepare("INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id) VALUES ('mine', 'page', 'Mine', 'mine', '{}', 'u1')").run();

    const result = await removeSampleContent(conn.db, 'verbena');
    expect(result).toEqual({ removed: 1, kept: 1 });
    const slugs = (raw.prepare('SELECT slug FROM posts ORDER BY slug').all() as Array<{ slug: string }>).map((r) => r.slug);
    expect(slugs).toEqual(['hello-sample', 'mine']);
    // the edited post still uses the term, so the term stays
    expect(count('terms')).toBe(1);
  });

  it('imports tag terms (tag and post_tag spellings) and stores content as a blocks array', async () => {
    const file = JSON.stringify({
      version: 1,
      terms: [
        { taxonomy: 'tag', name: 'Guides', slug: 'guides' },
        { taxonomy: 'post_tag', name: 'News', slug: 'news-tag' },
      ],
      posts: [
        { type: 'post', slug: 'tagged', title: 'Tagged', content: doc('Body text'), terms: ['tag:guides', 'post_tag:news-tag'] },
      ],
    });
    const sample = parseSampleContent(file);
    expect(await planSampleContent(conn.db, sample)).toMatchObject({ addPosts: 1, addTerms: 2, skipped: [] });
    await addSampleContent(conn.db, 'verbena', sample, 'u1');
    const terms = raw.prepare('SELECT taxonomy_slug, slug FROM terms ORDER BY slug').all() as Array<{ taxonomy_slug: string; slug: string }>;
    expect(terms).toEqual([
      { taxonomy_slug: 'post_tag', slug: 'guides' },
      { taxonomy_slug: 'post_tag', slug: 'news-tag' },
    ]);
    expect(count('post_terms')).toBe(2);
    const row = raw.prepare("SELECT content_blocks FROM posts WHERE slug = 'tagged'").get() as { content_blocks: string };
    const blocks = JSON.parse(row.content_blocks) as unknown;
    expect(Array.isArray(blocks)).toBe(true);
    expect(blocks).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }]);
    // Adding again adds nothing twice.
    const again = await addSampleContent(conn.db, 'verbena', sample, 'u1');
    expect(again.addTerms).toBe(0);
    expect(count('terms')).toBe(2);
  });

  it('keeps a sample term the owner renamed, even when no post uses it any more', async () => {
    await addSampleContent(conn.db, 'verbena', parseSampleContent(FILE), 'u1');
    raw.prepare("UPDATE terms SET name = 'My news' WHERE slug = 'news'").run();
    raw.prepare("DELETE FROM post_terms").run();
    await removeSampleContent(conn.db, 'verbena');
    expect(count('posts')).toBe(0);
    expect((raw.prepare('SELECT name FROM terms').get() as { name: string }).name).toBe('My news');
  });

  it('removing twice or without adding does nothing', async () => {
    expect(await removeSampleContent(conn.db, 'verbena')).toEqual({ removed: 0, kept: 0 });
    await addSampleContent(conn.db, 'verbena', parseSampleContent(FILE), 'u1');
    await removeSampleContent(conn.db, 'verbena');
    expect(count('posts')).toBe(0);
    expect(count('terms')).toBe(0);
    expect(await removeSampleContent(conn.db, 'verbena')).toEqual({ removed: 0, kept: 0 });
  });
});
