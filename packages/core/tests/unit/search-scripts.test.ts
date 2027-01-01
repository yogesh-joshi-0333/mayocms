import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { buildSearchSnippet, ensureFtsIndex, searchPublishedFts, showsText } from '../../src/server/services/content/search-service.js';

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

  it('finds names, versions and addresses typed with their punctuation', () => {
    post('punct', 'Notes', "Sean O'Brien runs node.js 24.11 and answers at hello@example.com");
    for (const query of ["o'brien", 'O’Brien', 'node.js', '24.11', 'hello@example.com', 'node.js brien', '(node.js)']) {
      expect(searchPublishedFts(sqlite, query).map((h) => h.id), query).toEqual(['punct']);
    }
    expect(searchPublishedFts(sqlite, '% - _')).toEqual([]);
    expect(buildSearchSnippet('node.js', null, 'We use node.js here')).toContain('<mark>node</mark>.<mark>js</mark>');
  });

  it('a search in the stored blocks counts only what a visitor can read', () => {
    const contentBlocks = JSON.stringify([{ type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', text: '日本語の庭園です。' }] }]);
    const stored = { title: 'Garden', excerpt: null, contentBlocks };
    expect(showsText(stored, '庭園')).toBe(true);
    expect(showsText(stored, 'GARDEN')).toBe(true);
    expect(showsText(stored, 'paragraph')).toBe(false);
  });
});
