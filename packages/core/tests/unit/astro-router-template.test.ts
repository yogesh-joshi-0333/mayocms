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
