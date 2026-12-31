import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';
import { blocksToHtml } from '../../src/server/services/content/tiptap-html.js';
import { normalizeEmbedUrl, oembedEndpointFor, parseOembedResponse } from '../../src/server/services/content/embeds.js';
import {
  parseGenericZipImport,
  resolveImportSlug,
  type GenericPost,
} from '../../src/server/services/importer/generic-import.js';
import { validatePatternInput } from '../../src/server/services/content/editor-patterns.js';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (level: number, text: string) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });

describe('more blocks (67) + video/audio blocks (72)', () => {
  it('validates the new block types and refuses unsafe attributes', () => {
    expect(validateContentBlocks([{ type: 'toc', attrs: { title: 'Contents' } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'toc', attrs: { title: 3 } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'details', attrs: { summary: 'More' }, content: [para('Hidden')] }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'details', attrs: { summary: '' }, content: [para('x')] }]).valid).toBe(false);
    expect(
      validateContentBlocks([
        { type: 'beforeAfter', attrs: { beforeUrl: '/a.jpg', afterUrl: '/b.jpg', beforeLabel: 'Before', afterLabel: 'After', alt: 'Room' } },
      ]).valid,
    ).toBe(true);
    expect(validateContentBlocks([{ type: 'beforeAfter', attrs: { beforeUrl: 'javascript:alert(1)', afterUrl: '/b.jpg' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'video', attrs: { src: '/v.mp4', title: 'Clip' } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'audio', attrs: { src: 'https://example.com/a.mp3' } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'video', attrs: { src: 'data:text/html,x' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'x' }] }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'codeBlock', attrs: { language: 'ts" onload="x' }, content: [] }]).valid).toBe(false);
  });

  it('renders heading anchors, a contents list, details, before/after and media without scripts', () => {
    const html = blocksToHtml([
      { type: 'toc', attrs: { title: 'Contents' } },
      heading(2, 'તાજી બ્રેડ'),
      para('One'),
      heading(3, 'Details & more'),
      heading(2, 'Details & more'),
      { type: 'details', attrs: { summary: 'Show <b>more</b>' }, content: [para('Inside')] },
      { type: 'beforeAfter', attrs: { beforeUrl: '/a.jpg', afterUrl: '/b.jpg', beforeLabel: 'Before', afterLabel: 'After', alt: 'Room "x"' } },
      { type: 'video', attrs: { src: '/v.mp4', title: 'Clip' } },
      { type: 'audio', attrs: { src: '/a.mp3', title: 'Song' } },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'a<b' }] },
    ] as never);
    expect(html).toContain('href="#taji-bred"');
    expect(html).toContain('id="taji-bred"');
    expect(html).toContain('href="#details-more"');
    expect(html).toContain('href="#details-more-2"');
    expect(html).toContain('id="details-more-2"');
    expect(html).toContain('<details');
    expect(html).toContain('Show &lt;b&gt;more&lt;/b&gt;');
    expect(html).toContain('Before');
    expect(html).toContain('alt="Room &quot;x&quot; (before)"');
    expect(html).toContain('<video');
    expect(html).toContain('preload="none"');
    expect(html).toContain('<audio');
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('a&lt;b');
    expect(html).not.toContain('<script');
  });
});

describe('Spotify embed + oEmbed allow-list (72)', () => {
  it('normalises Spotify links and refuses look-alike hosts', () => {
    expect(normalizeEmbedUrl('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x')?.url).toBe(
      'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC',
    );
    expect(normalizeEmbedUrl('https://open.spotify.com.evil.example/track/4uLU6hMCjMI75M1A2tKUQC')).toBeNull();
    expect(normalizeEmbedUrl('https://open.spotify.com/user/someone')).toBeNull();
  });

  it('builds oEmbed endpoints only on fixed provider hosts, from the id alone', () => {
    expect(oembedEndpointFor('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=9')).toBe(
      'https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json',
    );
    expect(oembedEndpointFor('https://vimeo.com/123456789')).toContain('https://vimeo.com/api/oembed.json?url=');
    expect(oembedEndpointFor('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toContain('https://open.spotify.com/oembed?url=');
    expect(oembedEndpointFor('https://169.254.169.254/latest/meta-data')).toBeNull();
    expect(oembedEndpointFor('https://www.youtube.com@evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it('keeps only plain fields from a provider answer', () => {
    const parsed = parseOembedResponse({
      title: '  A <b>title</b>  ',
      author_name: 'Maker',
      provider_name: 'YouTube',
      thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg',
      html: '<script>alert(1)</script>',
    });
    expect(parsed).toEqual({
      title: 'A <b>title</b>',
      authorName: 'Maker',
      providerName: 'YouTube',
      thumbnailUrl: 'https://i.ytimg.com/vi/x/hq.jpg',
    });
    expect(parseOembedResponse({ thumbnail_url: 'javascript:alert(1)' })?.thumbnailUrl).toBeNull();
    expect(parseOembedResponse('nope')).toBeNull();
  });
});

const post = (title: string, body: string): GenericPost => ({
  title,
  slug: 'taji-bred',
  excerpt: null,
  contentBlocks: [para(body)],
  status: 'draft',
  visibility: 'public',
  publishedAt: null,
  tags: [],
  categories: [],
  postTypeSlug: 'post',
});

describe('same-title import (76/77, Gujarati titles)', () => {
  it('numbers distinct same-title posts and still spots a true repeat', async () => {
    const seen = new Map<string, string>();
    const lookup = async () => null;
    const a = post('તાજી બ્રેડ', 'first');
    const b = post('તાજી બ્રેડ', 'second, different');
    const repeat = post('તાજી બ્રેડ', 'first');
    expect(await resolveImportSlug(a, seen, lookup)).toBe('taji-bred');
    expect(await resolveImportSlug(b, seen, lookup)).toBe('taji-bred-2');
    expect(await resolveImportSlug(repeat, seen, lookup)).toBeNull();
  });

  it('numbers around a different post already on the site, and skips its own repeat run', async () => {
    const onSite = new Map([['taji-bred', post('તાજી બ્રેડ', 'older different post')]]);
    const lookup = async (slug: string) => onSite.get(slug) ?? null;
    const incoming = post('તાજી બ્રેડ', 'new post');
    expect(await resolveImportSlug(incoming, new Map(), lookup)).toBe('taji-bred-2');
    onSite.set('taji-bred-2', post('તાજી બ્રેડ', 'new post'));
    expect(await resolveImportSlug(post('તાજી બ્રેડ', 'new post'), new Map(), lookup)).toBeNull();
  });
});

describe('zip archive import (76/77)', () => {
  it('imports Markdown and CSV entries, ignores junk, reports bad entries', () => {
    const zip = new AdmZip();
    zip.addFile('posts/one.md', Buffer.from('# First post\n\nHello from markdown.'));
    zip.addFile('posts/two.md', Buffer.from('---\ntitle: Second post\n---\nBody two.'));
    zip.addFile('more.csv', Buffer.from('title,content\nThird post,From csv'));
    zip.addFile('__MACOSX/._one.md', Buffer.from('junk'));
    zip.addFile('images/pic.png', Buffer.from([0x89, 0x50]));
    zip.addFile('nested.zip', Buffer.from('PK\x03\x04junk'));
    const { posts, errors, files } = parseGenericZipImport(zip.toBuffer());
    expect(files).toBe(3);
    expect(posts.map((p) => p.title).sort()).toEqual(['First post', 'Second post', 'Third post']);
    expect(errors.some((e) => e.item === 'nested.zip')).toBe(true);
  });

  it('refuses a file that is not a zip', () => {
    expect(() => parseGenericZipImport(Buffer.from('not a zip at all'))).toThrow(/zip/i);
  });
});

describe('reusable patterns (69)', () => {
  it('accepts a named block list and refuses junk or oversized patterns', () => {
    expect(validatePatternInput({ name: '  Intro  ', blocks: [para('Hi')] })).toMatchObject({ name: 'Intro' });
    expect(() => validatePatternInput({ name: '', blocks: [para('Hi')] })).toThrow(/name/i);
    expect(() => validatePatternInput({ name: 'x', blocks: [{ type: 'nope' }] })).toThrow(/block/i);
    expect(() => validatePatternInput({ name: 'x', blocks: [] })).toThrow(/block/i);
  });
});
