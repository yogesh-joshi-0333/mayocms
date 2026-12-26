import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '../../src/admin', rel), 'utf8');

// QA U14-U17: the admin must not offer things a role cannot do, and must not hide real buttons.
describe('admin screens fit the role and the screen (U14-U17)', () => {
  it('U14: the colour button sits in the top bar, not floating over the page', () => {
    const src = read('components/AdminLayout.tsx');
    expect(src).not.toMatch(/fixed bottom-6 right-6/);
    expect(src).toMatch(/<header[\s\S]*Choose the admin colour[\s\S]*<\/header>/);
  });
  it('U15: a title in the list opens the editor', () => {
    expect(read('views/ContentListView.tsx')).toMatch(/onClick=\{\(\) => onEditItem\(item\.id\)\}\s+className="font-medium/);
  });
  it('U16: the dashboard hides drafts and site shortcuts from roles that cannot use them', () => {
    const src = read('views/DashboardView.tsx');
    expect(src).toMatch(/can\('posts:create'\) && \(\s*<form/);
    expect(src).toMatch(/canManageSite && \(\s*<div className="pt-3/);
    expect(src).toMatch(/setDraftError\(/);
  });
  it('U17: no Content menu, New button or Publish choices without the permission; unopenable posts show the reason', () => {
    expect(read('components/AdminLayout.tsx')).toMatch(/postTypes\.length > 0 && hasPermission\('posts:create'\)/);
    expect(read('views/ContentListView.tsx')).toMatch(/canCreate &&/);
    const editor = read('views/PostEditorView.tsx');
    expect(editor).toMatch(/canPublish && \(status === 'draft'/);
    expect(editor).toMatch(/setLoadError\(/);
    expect(read('AdminApp.tsx')).toMatch(/canPublish=\{[^}]*posts:publish/);
  });
});
