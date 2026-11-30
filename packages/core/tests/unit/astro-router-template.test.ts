import { describe, it, expect } from 'vitest';
import { routerPageSource } from '../../src/server/services/themes/astro-router-template.js';

describe('routerPageSource', () => {
  it('emits a POSIX router even when the default templates path is a Windows path', () => {
    const source = routerPageSource({
      defaultTemplatesDir: 'C:\\site\\node_modules\\mayocms\\themes\\default\\templates',
    });
    expect(source).toContain("import.meta.glob('../templates/*.astro')");
    expect(source).toContain('resolveRoute');
    expect(source).not.toContain('\\');
  });
});
