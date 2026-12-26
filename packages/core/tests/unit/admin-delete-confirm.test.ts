import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '../../src/admin', rel), 'utf8');

// QA U3/U42: one click must not delete a photo or a category, or make someone administrator.
describe('admin asks before destructive one-click actions (U3, U42)', () => {
  it('asks before deleting a category or tag', () => {
    expect(read('views/TaxonomiesView.tsx')).toMatch(/handleDelete[\s\S]*?confirmDialog\(/);
  });
  it('asks before deleting one media file', () => {
    const src = read('components/MediaLibraryModal.tsx');
    expect(src).toMatch(/const handleDelete = async \(id: string\) => \{[\s\S]*?confirmDialog\(/);
  });
  it('asks before changing a role and before deleting a post for good', () => {
    expect(read('views/UsersView.tsx')).toMatch(/handleRoleChange[\s\S]*?confirmDialog\(/);
    expect(read('views/ContentListView.tsx')).toMatch(/Delete for good/);
  });
  it('offers Undo after moving a post to Trash', () => {
    expect(read('views/ContentListView.tsx')).toMatch(/>Undo</);
  });
  it('writes the post type slug pattern with an escaped hyphen so Chrome accepts it', () => {
    expect(read('views/SchemaBuilderView.tsx')).toContain('pattern="[a-z0-9\\-]{2,40}"');
    expect(() => new RegExp('^(?:[a-z0-9\\-]{2,40})$', 'v')).not.toThrow();
  });
});
