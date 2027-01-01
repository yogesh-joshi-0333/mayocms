import AdmZip from 'adm-zip';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  parseCsv,
  parseFeed,
  parseGenericImport,
  parseGenericUploads,
  parseGenericZipImport,
  parseGhostExport,
  parseMarkdownPost,
} from '../../src/server/services/importer/generic-import.js';

const mediumPost = (title: string) => `<!DOCTYPE html><html><head><title>${title} – Medium</title>
<link rel="canonical" href="https://medium.com/@someone/${title.toLowerCase().replace(/\s+/g, '-')}-1234abcd" /></head>
<body><article class="h-entry"><h1>${title}</h1>
<section class="e-content"><p>Body of ${title}.</p></section></article></body></html>`;

describe('AG13 import leftovers (tasks 76/77)', () => {
  it('CSV/JSON/Markdown visibility never widens: only explicit public stays public', () => {
    const csv = parseGenericImport(
      'title,content,status,visibility\nOpen,One,published,public\nMembers,Two,published,members\nPaid,Three,published,paid\nOdd,Four,published,subscribers\nPlain,Five,published,\n',
      'csv'
    );
    expect(csv.posts.map((p) => [p.title, p.visibility])).toEqual([
      ['Open', 'public'],
      ['Members', 'members'],
      ['Paid', 'members'],
      ['Odd', 'members'],
      ['Plain', 'public'],
    ]);
    const md = parseMarkdownPost('---\ntitle: Secret Notes\nvisibility: members\ndraft: false\n---\n\nBody.');
    expect(md).toMatchObject({ status: 'published', visibility: 'members' });
  });

  it('JSON rows: WordPress REST rendered fields read, bad rows named, numeric tag ids dropped', () => {
    const { posts, errors } = parseGenericImport(JSON.stringify([
      {
        title: { rendered: 'Rest Post' },
        content: { rendered: '<p>Rest body</p>' },
        excerpt: { rendered: '<p>Short</p>' },
        slug: 'rest-post',
        status: 'publish',
        date: '2026-01-02T10:00:00',
        tags: [3, 5],
        categories: [{ name: 'News' }],
      },
      'not a row',
      { title: 'Second', body: 'Words', tags: ['kept'] },
    ]), 'json');
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({ title: 'Rest Post', slug: 'rest-post', status: 'published', tags: [], categories: ['News'] });
    expect(JSON.stringify(posts[0]!.contentBlocks)).toContain('Rest body');
    expect(posts[0]!.excerpt).not.toContain('[object');
    expect(errors).toEqual([{ item: 'Row 2', error: expect.stringMatching(/not.*object|row/i) }]);
  });

  it('CSV from a spreadsheet: sep= line, tab-delimited and UTF-16 uploads', () => {
    expect(parseCsv('sep=;\ntitle;slug\nA;a\n')).toEqual([{ title: 'A', slug: 'a' }]);
    const tsv = parseGenericUploads([{ name: 'posts.tsv', buffer: Buffer.from('title\tcontent\nTabbed\tBody\n') }]);
    expect(tsv.posts.map((p) => p.title)).toEqual(['Tabbed']);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('title,content\nUnicode,Body\n', 'utf16le')]);
    const decoded = parseGenericUploads([{ name: 'posts.csv', buffer: utf16 }]);
    expect(decoded.posts.map((p) => p.title)).toEqual(['Unicode']);
  });

  it('several uploaded files: a zip among Markdown files is opened, not dropped or read as text', () => {
    const zip = new AdmZip();
    zip.addFile('posts/zipped-story-1234abcd.html', Buffer.from(mediumPost('Zipped Story')));
    const result = parseGenericUploads([
      { name: 'loose.md', buffer: Buffer.from('# Loose Post\n\nLoose body.') },
      { name: 'medium-export.zip', buffer: zip.toBuffer() },
      { name: 'broken.json', buffer: Buffer.from('{nope') },
    ]);
    expect(result.posts.map((p) => p.title).sort()).toEqual(['Loose Post', 'Zipped Story']);
    expect(result.files).toBe(2);
    expect(result.errors.some((e) => e.item.includes('broken.json'))).toBe(true);
  });

  it('a Medium export zip imports only its posts/, account data files stay out', () => {
    const zip = new AdmZip();
    zip.addFile('export/posts/2024-01-02_first-story-1234abcd.html', Buffer.from(mediumPost('First Story')));
    zip.addFile('export/profile/profile.html', Buffer.from(mediumPost('Profile Page')));
    zip.addFile('export/bookmarks/bookmarks.json', Buffer.from(JSON.stringify([{ title: 'Bookmark Row', body: 'x' }])));
    zip.addFile('export/claps/claps.csv', Buffer.from('title,content\nClap Row,x\n'));
    const { posts, files } = parseGenericZipImport(zip.toBuffer());
    expect(files).toBe(1);
    expect(posts.map((p) => p.title)).toEqual(['First Story']);
  });

  it('Markdown folder zip: index.md takes its folder name, _drafts stays draft, local pictures are named', () => {
    const zip = new AdmZip();
    zip.addFile('blog/my-trip/index.md', Buffer.from('Trip words.\n\n![Beach](images/beach.png)'));
    zip.addFile('blog/_drafts/secret-plan.md', Buffer.from('---\ntitle: Secret Plan\ndraft: false\n---\n\nNot yet.'));
    zip.addFile('blog/my-trip/images/beach.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const { posts, errors } = parseGenericZipImport(zip.toBuffer());
    const trip = posts.find((p) => p.slug === 'my-trip');
    expect(trip?.title).toBe('my trip');
    expect(posts.find((p) => p.title === 'Secret Plan')?.status).toBe('draft');
    expect(errors.some((e) => /picture/i.test(e.item + e.error))).toBe(true);
  });

  it('Markdown frontmatter: TOML, published flag and quoted list items', () => {
    const toml = parseMarkdownPost('+++\ntitle = "TOML Post"\ndate = 2026-03-04\ndraft = false\ntags = ["one", "two"]\n+++\n\nBody.');
    expect(toml).toMatchObject({ title: 'TOML Post', status: 'published', tags: ['one', 'two'] });
    expect(toml.publishedAt).toBe('2026-03-04T00:00:00.000Z');
    expect(JSON.stringify(toml.contentBlocks)).not.toContain('+++');
    expect(parseMarkdownPost('---\ntitle: Live One\npublished: true\n---\n\nBody.').status).toBe('published');
    expect(parseMarkdownPost('---\ntitle: Held One\npublished: false\ndraft: false\n---\n\nBody.').status).toBe('draft');
    expect(parseMarkdownPost('---\ntitle: Quoted\ntags: ["alpha", \'beta\']\n---\n\nBody.').tags).toEqual(['alpha', 'beta']);
  });

  it('Ghost internal tags stay internal and Atom picks the alternate link', () => {
    const ghost = JSON.stringify({
      db: [{ data: {
        posts: [{ id: 'p1', title: 'Ghost Post', slug: 'ghost-post', html: '<p>Boo</p>', status: 'published' }],
        tags: [
          { id: 't1', name: 'Public Tag', slug: 'public-tag', visibility: 'public' },
          { id: 't2', name: '#internal', slug: 'hash-internal', visibility: 'internal' },
        ],
        posts_tags: [
          { post_id: 'p1', tag_id: 't1' },
          { post_id: 'p1', tag_id: 't2' },
        ],
      } }],
    });
    expect(parseGhostExport(ghost)[0]!.tags).toEqual(['Public Tag']);

    const atom = parseFeed(
      '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom One</title>' +
      '<link rel="self" href="https://old.example/feed.xml"/><link rel="alternate" href="https://old.example/atom-one"/>' +
      '<published>2026-01-03T00:00:00Z</published><summary>S</summary><content type="html">&lt;p&gt;Body&lt;/p&gt;</content></entry></feed>'
    );
    expect(atom[0]).toMatchObject({ title: 'Atom One', slug: 'atom-one' });
  });

  it('the admin card can pick HTML and TSV files, not only zip/Markdown/CSV', () => {
    const card = readFileSync(new URL('../../src/admin/components/GenericImportCard.tsx', import.meta.url), 'utf8');
    expect(card).toContain('.html');
    expect(card).toContain('.htm');
    expect(card).toContain('.tsv');
    expect(card).toMatch(/Medium/);
  });
});
