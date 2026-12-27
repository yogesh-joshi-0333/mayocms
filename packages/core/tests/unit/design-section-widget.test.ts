import { describe, it, expect } from 'vitest';
import { WIDGETS, fillWidgets, sectionSlugs, type WidgetContext } from '../../src/server/services/content/design-layout.js';

// U92: a saved section is made once and used on many pages through a "section" widget.
const base = { post: { title: 'x' }, site: { title: 'Site' }, categories: [], tags: [], menu: [], recent: [] };
const ctx = (sections?: Map<string, string>) => ({ ...base, sections }) as unknown as WidgetContext;
const el = '<div class="m-section-ref" data-mayo-widget="section" data-mayo-section="promo"></div>';

describe('section widget', () => {
  it('is a known widget', () => {
    expect(WIDGETS).toContain('section');
  });

  it('is filled with the saved section', () => {
    const out = fillWidgets(el, ctx(new Map([['promo', '<p>Sale</p>']])));
    expect(out).toContain('<p>Sale</p>');
  });

  it('stays empty when the section does not exist', () => {
    const out = fillWidgets(el, ctx(new Map()));
    expect(out).toBe(el);
  });

  it('lists the slugs a design uses, at most 10, without duplicates', () => {
    const html = el + el + '<div data-mayo-section="a-b_1"></div>' + '<div data-mayo-section="Bad Slug"></div>';
    expect(sectionSlugs(html)).toEqual(['promo', 'a-b_1']);
    const many = Array.from({ length: 15 }, (_, i) => `<div data-mayo-section="s${i}"></div>`).join('');
    expect(sectionSlugs(many)).toHaveLength(10);
  });
});
