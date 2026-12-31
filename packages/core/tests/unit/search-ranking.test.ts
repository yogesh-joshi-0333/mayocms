import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { ensureFtsIndex, searchPublishedFts } from '../../src/server/services/content/search-service.js';

describe('search ranks first and still hides what is not public', () => {
  const sqlite = new Database(':memory:');
  sqlite.exec('CREATE TABLE posts (id TEXT PRIMARY KEY, post_type_slug TEXT, slug TEXT, title TEXT, excerpt TEXT, content_blocks TEXT, status TEXT, visibility TEXT, published_at TEXT)');
  ensureFtsIndex(sqlite);
  const post = (id: string, status: string, text: string) => {
    sqlite.prepare('INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(id, 'post', id, id, '', '[]', status, 'public');
    sqlite.prepare('INSERT INTO posts_fts (post_id, post_type, slug, title, excerpt, content_text) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'post', id, id, '', text);
  };
  // 250 entries that outrank everything but whose posts are drafts (an index left out of date).
  for (let i = 0; i < 250; i++) post(`draft${i}`, 'draft', 'lamp lamp lamp lamp');
  post('visible', 'published', 'a lamp and many other words about something else entirely, at some length');

  it('finds a public post ranked below many hidden ones', () => {
    expect(searchPublishedFts(sqlite, 'lamp', 10).map((h) => h.id)).toEqual(['visible']);
  });

  it('returns a full page, best first, without hidden posts', () => {
    for (let i = 0; i < 30; i++) post(`public${i}`, 'published', 'lamp lamp lamp lamp lamp lamp lamp');
    const hits = searchPublishedFts(sqlite, 'lamp', 10);
    expect(hits).toHaveLength(10);
    expect(hits.every((h) => h.id.startsWith('public'))).toBe(true);
    expect(hits[0]!.snippet).toContain('<mark>lamp</mark>');
  });
});
