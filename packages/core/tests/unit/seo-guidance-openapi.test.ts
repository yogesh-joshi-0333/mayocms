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
