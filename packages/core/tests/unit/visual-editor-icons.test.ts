import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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

  it('reads "an uppercase letter" in the password rule and names header/footer switches correctly', () => {
    expect(read('views/ResetPasswordView.tsx')).not.toContain('an letter');
    expect(read('views/ThemeBuilderView.tsx')).not.toContain('Use for all {t.name');
  });
});
