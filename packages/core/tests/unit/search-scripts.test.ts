import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { ensureFtsIndex, searchPublishedFts } from '../../src/server/services/content/search-service.js';

describe('search finds words written in other scripts', () => {
  const sqlite = new Database(':memory:');
  sqlite.exec('CREATE TABLE posts (id TEXT PRIMARY KEY, post_type_slug TEXT, slug TEXT, title TEXT, excerpt TEXT, content_blocks TEXT, status TEXT, visibility TEXT, published_at TEXT)');
  ensureFtsIndex(sqlite);
  const post = (id: string, title: string, text: string) => {
    sqlite.prepare('INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(id, 'post', id, title, '', '[]', 'published', 'public');
    sqlite.prepare('INSERT INTO posts_fts (post_id, post_type, slug, title, excerpt, content_text) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'post', id, title, '', text);
  };
  post('gu', 'ગુજરાતી સમાચાર', 'આજનો દિવસ સરસ છે');
  post('hi', 'हिन्दी समाचार', 'आज का दिन अच्छा है');
  post('en', 'English news', 'plain english text');

  it('finds Gujarati by the whole word and by its beginning', () => {
    expect(searchPublishedFts(sqlite, 'સમાચાર').map((h) => h.id)).toEqual(['gu']);
    expect(searchPublishedFts(sqlite, 'ગુજ').map((h) => h.id)).toEqual(['gu']);
  });
  it('finds Hindi by the whole word and by its beginning', () => {
    expect(searchPublishedFts(sqlite, 'हिन्दी').map((h) => h.id)).toEqual(['hi']);
    expect(searchPublishedFts(sqlite, 'अच्छा').map((h) => h.id)).toEqual(['hi']);
    expect(searchPublishedFts(sqlite, 'हिन्').map((h) => h.id)).toEqual(['hi']);
  });
  it('keeps English results and survives quotes and stars', () => {
    expect(searchPublishedFts(sqlite, 'english').map((h) => h.id)).toEqual(['en']);
    expect(() => searchPublishedFts(sqlite, '"સમાચાર* "" *')).not.toThrow();
    expect(searchPublishedFts(sqlite, '"english"*').map((h) => h.id)).toEqual(['en']);
  });
});
