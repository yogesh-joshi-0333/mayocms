import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = (p: string) => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

describe('editor toolbar (U12)', () => {
  const editor = src('admin/editor/TipTapEditor.tsx');
  it('has numbered list, link, undo and redo with names for screen readers', () => {
    for (const name of ['Numbered list', 'Link', 'Undo', 'Redo']) expect(editor).toContain(`aria-label="${name}"`);
    expect(editor).toContain('toggleOrderedList');
    expect(editor).toContain('.undo()');
    expect(editor).toContain('.redo()');
  });
  it('lets visible text name toolbar buttons, keeping longer wording only as a tooltip', () => {
    // A mismatched aria-label breaks label-in-name (axe serious): the accessible
    // name must contain the visible text, so these buttons carry no aria-label.
    for (const name of [
      'Insert Image from Media Library',
      'Insert Hero Block',
      'Insert Callout Block',
      'Insert Gallery Block',
      'Embed Form Block',
      'Insert Columns Block',
      'Insert Button Block',
      'Insert Table (3 x 3 with header row)',
      'Insert a block from an active plugin',
      'Browse all blocks by category',
      'See every block in order and move them',
      'Find and replace words in this post',
    ]) {
      expect(editor).toContain(`title="${name}"`);
      expect(editor).not.toContain(`aria-label="${name}"`);
    }
  });
  it('opens the link window with Ctrl+K', () => {
    expect(editor).toMatch(/key\.toLowerCase\(\) === 'k'/);
  });
  it('no longer shows developer wording under the title', () => {
    expect(src('admin/views/PostEditorView.tsx')).not.toContain('Structured JSON');
  });
});

describe('error screens (U23)', () => {
  it('are readable on the dark admin', () => {
    const v = src('admin/views/RouteErrorViews.tsx');
    expect(v).not.toContain('text-slate-900 mb-2');
    expect(v).toContain('text-slate-50');
  });
  it('title the page in the breadcrumb', () => {
    expect(src('admin/AdminApp.tsx')).toContain("'Page not found'");
  });
});

describe('setup wizard wording (U25)', () => {
  it('has no typo and no developer words', () => {
    const all = ['SetupWizard', 'StepAdminUser', 'StepBranding', 'StepDatabase', 'StepHealth'].map((f) => src(`admin/setup/${f}.tsx`)).join('\n');
    expect(all).not.toContain('lowercase,,');
    for (const w of ['Argon2id', 'WAL', 'lockfile', 'White-Label']) expect(all).not.toContain(w);
  });
});

describe('plain wording (U27)', () => {
  it('has no literal backticks on Themes and Plugins', () => {
    expect(src('admin/views/ThemesView.tsx')).not.toContain('(`.zip`');
    expect(src('admin/views/PluginsView.tsx')).not.toContain('(`.zip`');
  });
  it('payments links its guide', () => {
    expect(src('admin/views/PaymentsView.tsx')).not.toContain('See docs/payments.md.');
  });
});
