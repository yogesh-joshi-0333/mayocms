import { describe, expect, it } from 'vitest';
import { seoGuidance } from '../../src/shared/seo-guidance.js';
import { normalizeSeoRobots, resolveSeoDescription, isNoindexRobots } from '../../src/shared/seo.js';
import { buildOpenApi } from '../../src/server/http/openapi.js';

describe('SEO guidance (task 129): plain checks, no score', () => {
  it('previews title/description and flags missing description, skipped heading and missing alt text', () => {
    const g = seoGuidance({
      title: 'A useful post',
      seoTitle: '',
      description: '',
      excerpt: '',
      slug: 'a-useful-post',
      siteUrl: 'https://example.com',
      headings: [2, 4],
      images: [{ alt: '' }, { alt: 'A cat' }],
      internalLinks: 0,
      externalLinks: 1,
    });
    expect(g.preview.title).toBe('A useful post');
    expect(g.preview.url).toBe('https://example.com/a-useful-post');
    const byId = Object.fromEntries(g.checks.map((c) => [c.id, c.status]));
    expect(byId.description).toBe('missing');
    expect(byId.headings).toBe('warn');
    expect(byId['image-alt']).toBe('warn');
    expect(byId['internal-links']).toBe('warn');
    expect(g.checks.every((c) => c.fix.length > 0)).toBe(true);
    expect(JSON.stringify(g)).not.toMatch(/score/i);
  });

  it('passes a complete post and truncates the preview description at a word', () => {
    const long = `${'word '.repeat(50)}end`;
    const g = seoGuidance({
      title: 'T', description: long, slug: 't', headings: [2, 3],
      images: [{ alt: 'x' }], internalLinks: 2, externalLinks: 0,
    });
    expect(g.preview.description.length).toBeLessThanOrEqual(156);
    expect(g.preview.description.endsWith('…')).toBe(true);
    expect(g.checks.find((c) => c.id === 'description')?.status).toBe('warn');
  });

  it('previews the title cut where search results cut it, on one line', () => {
    const g = seoGuidance({
      title: `A very long title about\n  growing tomatoes   in small gardens and on sunny balconies`,
      slug: 'tomatoes', headings: [2], internalLinks: 1,
    });
    expect(g.preview.title.length).toBeLessThanOrEqual(61);
    expect(g.preview.title.endsWith('…')).toBe(true);
    expect(g.preview.title).not.toMatch(/\s{2,}|\n/);
    expect(g.checks.find((c) => c.id === 'title')?.status).toBe('warn');
  });

  it('warns on a Heading 1 in the text: the page title already is the h1', () => {
    const g = seoGuidance({
      title: 'Post', slug: 'post', headings: [1, 2], internalLinks: 1,
    });
    const headings = g.checks.find((c) => c.id === 'headings');
    expect(headings?.status).toBe('warn');
    expect(headings?.fix).toMatch(/Heading 2/);
  });

  it('does not call junk heading levels or link counts ok', () => {
    const g = seoGuidance({
      title: 'Post', slug: 'post', headings: [0], internalLinks: Number.NaN,
    });
    expect(g.checks.find((c) => c.id === 'headings')?.status).toBe('warn');
    expect(g.checks.find((c) => c.id === 'internal-links')?.status).toBe('warn');
  });

  it('a decorative picture needs no alt text; a described one still counts', () => {
    const g = seoGuidance({
      title: 'Post', slug: 'post', headings: [2], internalLinks: 1,
      images: [{ alt: '', decorative: true }, { alt: 'A cat' }],
    });
    expect(g.checks.find((c) => c.id === 'image-alt')?.status).toBe('ok');
    const missing = seoGuidance({
      title: 'Post', slug: 'post', headings: [2], internalLinks: 1,
      images: [{ alt: '', decorative: true }, { alt: '' }],
    });
    const check = missing.checks.find((c) => c.id === 'image-alt');
    expect(check?.status).toBe('warn');
    expect(check?.message).toContain('1 of 1');
  });
});

describe('SEO model helpers (task 116)', () => {
  it('description fallback: seo description, then excerpt (155), then tagline', () => {
    expect(resolveSeoDescription({ seoDescription: ' Own ', excerpt: 'Ex', tagline: 'Tag' })).toBe('Own');
    expect(resolveSeoDescription({ seoDescription: null, excerpt: 'Ex', tagline: 'Tag' })).toBe('Ex');
    expect(resolveSeoDescription({ excerpt: 'x'.repeat(200), tagline: 'Tag' })?.length).toBeLessThanOrEqual(156);
    expect(resolveSeoDescription({ tagline: 'Tag' })).toBe('Tag');
    expect(resolveSeoDescription({})).toBeNull();
  });

  it('robots values are a closed set; junk becomes null (follow site default)', () => {
    expect(normalizeSeoRobots('noindex, nofollow')).toBe('noindex, nofollow');
    expect(normalizeSeoRobots('NOINDEX')).toBe('noindex');
    expect(normalizeSeoRobots('index, follow')).toBeNull();
    expect(normalizeSeoRobots('noindex; DROP')).toBeNull();
    expect(normalizeSeoRobots(null)).toBeNull();
    expect(isNoindexRobots('noindex, follow')).toBe(true);
    expect(isNoindexRobots(null)).toBe(false);
  });
});

describe('OpenAPI status depth (QA5)', () => {
  it('documents the status codes handlers actually send, not only 200/201', () => {
    const doc = buildOpenApi();
    const all = new Set<string>();
    for (const methods of Object.values(doc.paths)) {
      for (const op of Object.values(methods)) {
        for (const code of Object.keys(op.responses as Record<string, unknown>)) all.add(code);
      }
    }
    // 202 (queued), 409 (conflict) and 422 (validation details) all occur in route handlers.
    expect(all.has('202')).toBe(true);
    expect(all.has('409')).toBe(true);
    expect(all.has('422')).toBe(true);
  });
});

describe('SEO guidance preview leftovers (task 129)', () => {
  it('previews the canonical address when one is set, and ignores a junk one', () => {
    const absolute = seoGuidance({
      title: 'Post', slug: 'post', siteUrl: 'https://example.com',
      canonicalUrl: 'https://example.com/original-post', headings: [2], internalLinks: 1,
    });
    expect(absolute.preview.url).toBe('https://example.com/original-post');
    const sameSite = seoGuidance({
      title: 'Post', slug: 'post', siteUrl: 'https://example.com/',
      canonicalUrl: '/original-post', headings: [2], internalLinks: 1,
    });
    expect(sameSite.preview.url).toBe('https://example.com/original-post');
    const junk = seoGuidance({
      title: 'Post', slug: 'post', siteUrl: 'https://example.com',
      canonicalUrl: 'javascript:alert(1)', headings: [2], internalLinks: 1,
    });
    expect(junk.preview.url).toBe('https://example.com/post');
  });

  it('says plainly when search engines are told to hide the page or not follow its links', () => {
    const hidden = seoGuidance({
      title: 'Post', slug: 'post', seoRobots: 'noindex, follow', headings: [2], internalLinks: 1,
    });
    const check = hidden.checks.find((c) => c.id === 'indexing');
    expect(check?.status).toBe('warn');
    expect(check?.message).toMatch(/hide|not list/i);
    const nofollow = seoGuidance({
      title: 'Post', slug: 'post', seoRobots: 'nofollow', headings: [2], internalLinks: 1,
    });
    expect(nofollow.checks.find((c) => c.id === 'indexing')?.status).toBe('warn');
    const normal = seoGuidance({
      title: 'Post', slug: 'post', seoRobots: '', headings: [2], internalLinks: 1,
    });
    expect(normal.checks.find((c) => c.id === 'indexing')?.status).toBe('ok');
    // Callers that do not pass the setting keep the old check list.
    const unset = seoGuidance({ title: 'Post', slug: 'post', headings: [2], internalLinks: 1 });
    expect(unset.checks.some((c) => c.id === 'indexing')).toBe(false);
  });

  it('accepts a nested page address, still flags an unusual one', () => {
    const nested = seoGuidance({
      title: 'Post', slug: 'guides/growing-tomatoes', headings: [2], internalLinks: 1,
    });
    expect(nested.checks.find((c) => c.id === 'slug')?.status).toBe('ok');
    expect(nested.preview.url).toBe('/guides/growing-tomatoes');
    for (const slug of ['My Post', 'my_post', 'guides//tomatoes', '-tomatoes']) {
      const g = seoGuidance({ title: 'Post', slug, headings: [2], internalLinks: 1 });
      expect(g.checks.find((c) => c.id === 'slug')?.status, slug).toBe('warn');
    }
  });

  it('measures the description as search results show it: one line, spaces collapsed', () => {
    const padded = `A useful guide${'\n'.repeat(40)}   to growing    tomatoes at home,\n with plain steps anyone can follow in a small garden.`;
    const g = seoGuidance({
      title: 'Post', description: padded, slug: 'post', headings: [2], internalLinks: 1,
    });
    expect(g.preview.description).not.toMatch(/\n|\s{2,}/);
    expect(g.checks.find((c) => c.id === 'description')?.status).toBe('ok');
  });
});
