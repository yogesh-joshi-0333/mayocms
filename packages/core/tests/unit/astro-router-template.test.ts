import { describe, it, expect } from 'vitest';
import { routerPageSource } from '../../src/server/services/themes/astro-router-template.js';

describe('astro-router-template', () => {
  it('generates forward-slash router source with import.meta.glob and resolveRoute', () => {
    const src = routerPageSource({
      defaultTemplatesDir: 'C:\\site\\node_modules\\mayocms\\themes\\default\\templates',
    });
    expect(src).toContain("import.meta.glob('../templates/*.astro')");
    expect(src).toContain('resolveRoute');
    expect(src).not.toContain('\\');
  });
});

describe('theme template for a plugin view', () => {
  it('tries plugin-<type> before the page templates and hands the view over', () => {
    const src = routerPageSource({ defaultTemplatesDir: '/site/themes/default/templates' });
    expect(src).toContain('plugin-${route.pluginViewType}');
    expect(src.indexOf('plugin-${route.pluginViewType}')).toBeLessThan(src.indexOf('...getCandidates(route.kind'));
    expect(src).toContain('view={route.pluginView}');
  });
});
