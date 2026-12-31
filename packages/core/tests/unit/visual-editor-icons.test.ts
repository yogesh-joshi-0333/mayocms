import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { siteParts } from '../../src/admin/views/ThemeBuilderView';

const read = (p: string) => readFileSync(new URL(`../../src/admin/${p}`, import.meta.url), 'utf8');

describe('visual editor toolbar icons (U50)', () => {
  it.each(['editor/DesignEditor.tsx', 'editor/ThemeVisualEditor.tsx'])('%s does not load Font Awesome from a CDN', (file) => {
    const src = read(file);
    expect(src).toContain("cssIcons: ''");
    expect(src).toContain('grapes-icons.css');
  });

  it('has its own glyph for the toolbar classes, with no outside URL', () => {
    const css = read('editor/grapes-icons.css');
    expect(css).toContain('.fa-arrows::before');
    expect(css).toContain('.fa-trash::before');
    expect(css).not.toMatch(/https?:\/\//);
  });

  it('Theme Builder lists shop and course pages only with a plugin, or when a design exists', () => {
    const slugs = (...args: Parameters<typeof siteParts>) => siteParts(...args).map((p) => p.slug).filter((s) => s.startsWith('_view-'));
    expect(slugs(false, {})).toEqual([]);
    expect(slugs(false, { '_view-cart': { empty: false }, '_view-course': { empty: true } })).toEqual(['_view-cart']);
    expect(slugs(true, {})).toHaveLength(3);
  });

  it('reads "an uppercase letter" in the password rule and names header/footer switches correctly', () => {
    expect(read('views/ResetPasswordView.tsx')).not.toContain('an letter');
    expect(read('views/ThemeBuilderView.tsx')).not.toContain('Use for all {t.name');
  });
});
