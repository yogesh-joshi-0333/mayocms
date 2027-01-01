import { describe, expect, it } from 'vitest';
import {
  detectGenericFormat,
  markdownToBlocks,
  parseCsv,
  parseFeed,
  parseGenericImport,
  parseGhostExport,
  parseMarkdownPost,
} from '../../src/server/services/importer/generic-import.js';

const textOf = (blocks: Array<Record<string, unknown>>): string => JSON.stringify(blocks);

describe('generic import parsers (tasks 76/77)', () => {
  it('parses RFC 4180 CSV: quoted commas, doubled quotes, CRLF, BOM, embedded newline', () => {
    const rows = parseCsv('﻿title,content\r\n"Hello, world","Say ""hi""\nthen go"\r\nSecond,plain\r\n');
    expect(rows).toEqual([
      { title: 'Hello, world', content: 'Say "hi"\nthen go' },
      { title: 'Second', content: 'plain' },
    ]);
  });

  it('detects semicolon CSV and refuses an unterminated quote', () => {
    expect(parseCsv('title;slug\nA;a\n')).toEqual([{ title: 'A', slug: 'a' }]);
    expect(() => parseCsv('title\n"open')).toThrow(/quote/i);
  });

  it('maps CSV rows to posts: status, date, tags, categories, slug from title', () => {
    const { posts, errors } = parseGenericImport(
      'title,content,status,date,tags,categories\nMy Post,"<p>Hi <script>alert(1)</script>there</p>",publish,2026-01-02,one; two,News\n,missing title,,,,\n',
      'csv'
    );
    expect(errors).toHaveLength(1);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ title: 'My Post', slug: 'my-post', status: 'published', tags: ['one', 'two'], categories: ['News'] });
    expect(posts[0]!.publishedAt).toBe('2026-01-02T00:00:00.000Z');
    expect(textOf(posts[0]!.contentBlocks)).not.toContain('script');
    expect(textOf(posts[0]!.contentBlocks)).toContain('there');
  });

  it('maps a JSON array and refuses a Mayo export shape', () => {
    const { posts } = parseGenericImport(JSON.stringify([{ title: 'J', body: 'Words', draft: true }]), 'json');
    expect(posts[0]).toMatchObject({ title: 'J', status: 'draft' });
    expect(() => parseGenericImport('{"data":{"posts":[]}}', 'json')).toThrow(/array/i);
  });

  it('parses Markdown frontmatter and body blocks with inline marks and safe links', () => {
    const post = parseMarkdownPost(
      ['---', 'title: Hello MD', 'date: 2026-03-04', 'tags: [a, b]', 'draft: false', '---', '', '# Head', '', 'A **bold** [link](javascript:alert(1)) and [ok](https://example.com).', '', '- one', '- two', '', '```js', 'const x = 1;', '```', '', '> quoted', '', '![Alt](https://example.com/p.png)'].join('\n'),
      'hello.md'
    );
    expect(post).toMatchObject({ title: 'Hello MD', slug: 'hello-md', status: 'published', tags: ['a', 'b'] });
    expect(post.contentBlocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'bulletList', 'codeBlock', 'blockquote', 'image']);
    expect(textOf(post.contentBlocks)).not.toContain('javascript:');
    expect(textOf(post.contentBlocks)).toContain('https://example.com');
  });

  it('a Markdown list keeps the number it starts with', () => {
    expect(markdownToBlocks('4. four\n5. five')[0]).toMatchObject({ type: 'orderedList', attrs: { start: 4 } });
    expect(markdownToBlocks('1. one')[0]).not.toHaveProperty('attrs');
  });

  it('markdown without frontmatter takes the first heading as title and stays draft', () => {
    const post = parseMarkdownPost('# Only Title\n\nBody text.');
    expect(post).toMatchObject({ title: 'Only Title', status: 'draft' });
  });

  it('markdown with frontmatter but no draft/status defaults to draft', () => {
    const post = parseMarkdownPost('---\ntitle: Frontmatter Only\ndate: 2026-03-04\n---\n\nBody text.', 'frontmatter-only.md');
    expect(post).toMatchObject({ title: 'Frontmatter Only', status: 'draft' });
    const explicit = parseMarkdownPost('---\ntitle: Explicit\nstatus: published\n---\n\nBody text.');
    expect(explicit).toMatchObject({ title: 'Explicit', status: 'published' });
  });

  it('parses RSS items and Atom entries, dedupe slug from link, categories as tags', () => {
    const rss = parseFeed(
      '<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><item><title>Feed Post</title><link>https://old.example/blog/feed-post/</link><pubDate>Fri, 02 Jan 2026 10:00:00 GMT</pubDate><category>News</category><description>Short</description><content:encoded><![CDATA[<p>Full body</p>]]></content:encoded></item></channel></rss>'
    );
    expect(rss[0]).toMatchObject({ title: 'Feed Post', slug: 'feed-post', status: 'draft', excerpt: 'Short', tags: ['News'] });
    expect(textOf(rss[0]!.contentBlocks)).toContain('Full body');
    const atom = parseFeed(
      '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom One</title><link href="https://old.example/atom-one"/><published>2026-01-03T00:00:00Z</published><summary>S</summary><content type="html">&lt;p&gt;Body&lt;/p&gt;</content></entry></feed>'
    );
    expect(atom[0]).toMatchObject({ title: 'Atom One', slug: 'atom-one', status: 'draft', excerpt: 'S' });
    expect(textOf(atom[0]!.contentBlocks)).toContain('Body');
  });

  it('parses a Ghost export: status, slug, html body, tags joined by id', () => {
    const ghost = JSON.stringify({
      db: [{ data: {
        posts: [
          { id: 'p1', title: 'Ghost Post', slug: 'ghost-post', html: '<p>Boo</p>', status: 'published', published_at: '2026-01-05T00:00:00.000Z', custom_excerpt: 'Ex' },
          { id: 'p2', title: 'Ghost Page', slug: 'about', html: '<p>About</p>', status: 'draft', type: 'page' },
        ],
        tags: [{ id: 't1', name: 'Spooky', slug: 'spooky' }],
        posts_tags: [{ post_id: 'p1', tag_id: 't1' }],
      } }],
    });
    const posts = parseGhostExport(ghost);
    expect(posts[0]).toMatchObject({ title: 'Ghost Post', slug: 'ghost-post', status: 'published', excerpt: 'Ex', tags: ['Spooky'], postTypeSlug: 'post' });
    expect(posts[1]).toMatchObject({ title: 'Ghost Page', status: 'draft', postTypeSlug: 'page' });
  });

  it('maps Ghost members/paid/tiers visibility to members-only, never public', () => {
    const ghost = JSON.stringify({
      db: [{ data: { posts: [
        { id: 'p1', title: 'Open', slug: 'open', html: '<p>Open</p>', status: 'published', visibility: 'public' },
        { id: 'p2', title: 'Members', slug: 'members', html: '<p>Members</p>', status: 'published', visibility: 'members' },
        { id: 'p3', title: 'Paid', slug: 'paid', html: '<p>Paid</p>', status: 'published', visibility: 'paid' },
        { id: 'p4', title: 'Tier', slug: 'tier', html: '<p>Tier</p>', status: 'published', visibility: 'tiers' },
        { id: 'p5', title: 'No Field', slug: 'no-field', html: '<p>Old export</p>', status: 'published' },
      ] } }],
    });
    expect(parseGhostExport(ghost).map((p) => [p.slug, p.visibility])).toEqual([
      ['open', 'public'],
      ['members', 'members'],
      ['paid', 'members'],
      ['tier', 'members'],
      ['no-field', 'public'],
    ]);
  });

  it('detects format from filename and content, never WordPress WXR', () => {
    expect(detectGenericFormat('title\nA', 'x.csv')).toBe('csv');
    expect(detectGenericFormat('# Hi', 'x.md')).toBe('markdown');
    expect(detectGenericFormat('[{"title":"A"}]')).toBe('json');
    expect(detectGenericFormat('{"db":[{"data":{"posts":[]}}]}')).toBe('ghost');
    expect(detectGenericFormat('<rss version="2.0"><channel></channel></rss>')).toBe('rss');
    expect(detectGenericFormat('<rss xmlns:wp="http://wordpress.org/export/1.2/"></rss>')).toBeNull();
    expect(detectGenericFormat('plain words')).toBeNull();
  });
});
