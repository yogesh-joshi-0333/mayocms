import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { searchPublishedFts, syncPostToFts } from '../../src/server/services/content/search-service.js';

// Security follow-up F10: a search snippet is shown on public pages, so text from a post must never reach it as HTML.
describe('search snippets are HTML-safe', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE posts (id TEXT PRIMARY KEY, status TEXT, visibility TEXT, post_type_slug TEXT, slug TEXT, title TEXT, excerpt TEXT, content_blocks TEXT, published_at TEXT)');
  });
  afterEach(() => db.close());

  const add = (id: string, text: string) => {
    db.prepare('INSERT INTO posts (id, status, visibility) VALUES (?, ?, ?)').run(id, 'published', 'public');
    syncPostToFts(db, {
      id, postTypeSlug: 'post', slug: id, title: `Title ${id}`, excerpt: null, status: 'published', visibility: 'public',
      contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text }] }]),
    });
  };

  it('escapes markup in the text and keeps only our own <mark> around the match', () => {
    add('a', 'Before <img src=x onerror=alert(1)> the hello world & <script>alert(2)</script> after');
    const [hit] = searchPublishedFts(db, 'hello');
    expect(hit?.snippet).toContain('<mark>hello</mark>');
    expect(hit?.snippet).not.toMatch(/<img|<script/i);
    expect(hit?.snippet).toContain('&lt;img');
    expect(hit?.snippet).toContain('&amp;');
  });

  it('leaves no marker characters behind, and handles several matches', () => {
    add('b', 'hello there, hello again, and hello once more');
    const [hit] = searchPublishedFts(db, 'hello');
    expect(hit?.snippet).not.toMatch(/[\u0001\u0002]/);
    expect(hit?.snippet.match(/<mark>hello<\/mark>/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('a post that tries to forge a highlight can only produce <mark>, never another tag', () => {
    add('c', 'hello \u0001<b onclick=1>x\u0002 end');
    const [hit] = searchPublishedFts(db, 'hello');
    expect(hit?.snippet).not.toMatch(/<(?!\/?mark>)/);
  });
});
