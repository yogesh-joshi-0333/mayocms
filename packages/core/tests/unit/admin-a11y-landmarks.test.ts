import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Source-level checks for small keyboard and screen reader points (audit UI-004, UI-005).
const read = (p: string) => readFileSync(new URL(`../../src/admin/${p}`, import.meta.url), 'utf8');

describe('admin keyboard and screen reader landmarks', () => {
  it('has a skip link that points at the main area', () => {
    const src = read('components/AdminLayout.tsx');
    expect(src).toContain('href="#main-content"');
    expect(src).toMatch(/<main id="main-content"/);
  });

  it('marks the editor toolbar and its toggle buttons', () => {
    const src = read('editor/TipTapEditor.tsx');
    expect(src).toContain('role="toolbar" aria-label="Text formatting"');
    for (const mark of ["'bold'", "'italic'", "'bulletList'", "'orderedList'", "'link'", "'blockquote'"]) {
      expect(src).toContain(`aria-pressed={editor.isActive(${mark})}`);
    }
  });
});
