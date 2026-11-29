import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getTemplateCandidates,
  resolveTemplateHierarchy,
} from '../../src/server/services/themes/template-hierarchy.js';

describe('TASK 6: WordPress Template Hierarchy Resolution', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'mayo-tpl-'));
    const tplDir = join(tempDir, 'themes', 'custom', 'templates');
    mkdirSync(tplDir, { recursive: true });
    writeFileSync(join(tplDir, 'single-portfolio.astro'), '<div>portfolio</div>');
    writeFileSync(join(tplDir, 'single.astro'), '<div>single</div>');
    writeFileSync(join(tplDir, 'page-about.astro'), '<div>about</div>');
    writeFileSync(join(tplDir, 'page.astro'), '<div>page</div>');
    writeFileSync(join(tplDir, 'category-news.astro'), '<div>cat-news</div>');
    writeFileSync(join(tplDir, 'category.astro'), '<div>cat</div>');
    writeFileSync(join(tplDir, 'archive.astro'), '<div>archive</div>');
    writeFileSync(join(tplDir, 'tag.astro'), '<div>tag</div>');
    writeFileSync(join(tplDir, 'search.astro'), '<div>search</div>');
    writeFileSync(join(tplDir, '404.astro'), '<div>404</div>');
    writeFileSync(join(tplDir, 'index.astro'), '<div>index</div>');
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('orders template candidates per WordPress hierarchy', () => {
    expect(getTemplateCandidates('single', 'product')).toEqual(['single-product', 'single']);
    expect(getTemplateCandidates('page', 'contact')).toEqual(['page-contact', 'page']);
    expect(getTemplateCandidates('category', 'tech')).toEqual([
      'category-tech',
      'category',
      'archive',
    ]);
    expect(getTemplateCandidates('tag', 'release')).toEqual(['tag-release', 'tag', 'archive']);
    expect(getTemplateCandidates('search')).toEqual(['search']);
    expect(getTemplateCandidates('404')).toEqual(['404']);
    expect(getTemplateCandidates('index')).toEqual(['index']);
  });

  it('resolves specific templates first and falls back down the hierarchy', () => {
    // Specific single-portfolio exists
    expect(resolveTemplateHierarchy('single', 'portfolio', 'custom', tempDir).templateName).toBe(
      'single-portfolio'
    );
    // single-event does not exist -> falls back to single
    expect(resolveTemplateHierarchy('single', 'event', 'custom', tempDir).templateName).toBe(
      'single'
    );
    // Specific page-about exists; page-faq falls back to page
    expect(resolveTemplateHierarchy('page', 'about', 'custom', tempDir).templateName).toBe(
      'page-about'
    );
    expect(resolveTemplateHierarchy('page', 'faq', 'custom', tempDir).templateName).toBe('page');
    // Specific category-news exists; category-other falls back to category
    expect(resolveTemplateHierarchy('category', 'news', 'custom', tempDir).templateName).toBe(
      'category-news'
    );
    expect(resolveTemplateHierarchy('category', 'other', 'custom', tempDir).templateName).toBe(
      'category'
    );
    // tag-unknown falls back to tag
    expect(resolveTemplateHierarchy('tag', 'unknown', 'custom', tempDir).templateName).toBe('tag');
    // search, 404, index
    expect(resolveTemplateHierarchy('search', undefined, 'custom', tempDir).templateName).toBe(
      'search'
    );
    expect(resolveTemplateHierarchy('404', undefined, 'custom', tempDir).templateName).toBe('404');
    expect(resolveTemplateHierarchy('index', undefined, 'custom', tempDir).templateName).toBe(
      'index'
    );
  });
});
