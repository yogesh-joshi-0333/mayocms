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

  it('traps focus in the media library modal without asking about search typing', () => {
    const src = read('components/MediaLibraryModal.tsx');
    expect(src).toContain('<ModalKeys onClose={onClose} askBeforeClose={false} />');
    const keys = read('components/ModalKeys.tsx');
    expect(keys).toContain('askBeforeClose = true');
    expect(keys).toContain('if (typed && askBeforeClose)');
  });

  it('keeps the closed mobile sidebar out of the tab order and moves focus with it', () => {
    const src = read('components/AdminLayout.tsx');
    expect(src).toContain('max-lg:invisible');
    expect(src).toContain('closeSidebarRef.current?.focus()');
    expect(src).toContain('openSidebarRef.current?.focus()');
  });

  it('gives the setup wizard a main landmark, current step, alert and step focus', () => {
    const src = read('setup/SetupWizard.tsx');
    expect(src).toContain('<main className="min-h-dvh flex items-center justify-center p-4 sm:p-6">');
    expect(src).toContain("aria-current={isActive ? 'step' : undefined}");
    expect(src).toMatch(/role="alert"[^>]*>\s*\{submitError\}/);
    expect(src).toContain("querySelector('h2')");
  });

  it('traps focus in the full-screen visual editors, starting on Close', () => {
    for (const file of ['editor/DesignEditor.tsx', 'editor/ThemeVisualEditor.tsx']) {
      const src = read(file);
      expect(src).toContain('<ModalKeys onClose={() => void close()} askBeforeClose={false} />');
      expect(src).toMatch(/data-autofocus.*aria-label="Close visual editor"/);
    }
  });

  it('marks the editor toolbar and its toggle buttons', () => {
    const src = read('editor/TipTapEditor.tsx');
    expect(src).toContain('role="toolbar" aria-label="Text formatting"');
    for (const mark of ["'bold'", "'italic'", "'bulletList'", "'orderedList'", "'link'", "'blockquote'"]) {
      expect(src).toContain(`aria-pressed={editor.isActive(${mark})}`);
    }
  });
});
