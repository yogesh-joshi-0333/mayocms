import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';

function testDb() {
  const conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  return conn;
}
import { siteSettings } from '../../src/server/db/schema.js';
import {
  createEditorPattern,
  deleteEditorPattern,
  listEditorPatterns,
  PatternValidationError,
  updateEditorPattern,
  validatePatternInput,
} from '../../src/server/services/content/editor-patterns.js';
import { getWidgetAreas, validateWidgets } from '../../src/server/services/content/widgets.js';
import { findMissingAlt } from '../../src/admin/editor/editor-a11y.js';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

async function seedSetting(db: ReturnType<typeof createDatabase>['db'], key: string, value: string) {
  await db.insert(siteSettings).values({ key, value, isPublic: false });
}

describe('reusable patterns stored-row hardening (69)', () => {
  it('lists only patterns whose blocks still pass the block validator, de-duplicated', async () => {
    const { db, close } = testDb();
    try {
      await seedSetting(db, 'editor_patterns', JSON.stringify([
        { id: 'a', name: 'Good', blocks: [para('Hi')], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
        { id: 'b', name: 'Bad blocks', blocks: [{ type: 'nope' }], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
        { id: 'c', name: 'Empty', blocks: [], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
        { id: 'a', name: 'Duplicate id', blocks: [para('Again')], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
        { id: 'd', name: '  ', blocks: [para('Nameless')], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
        { id: 'e', name: 'good', blocks: [para('Same name, other case')], createdBy: null, createdAt: '2027-01-01T00:00:00Z' },
      ]));
      const listed = await listEditorPatterns(db);
      expect(listed.map((p) => p.id)).toEqual(['a']);
    } finally {
      close();
    }
  });

  it('create, rename and delete round-trip through the settings row', async () => {
    const { db, close } = testDb();
    try {
      const made = await createEditorPattern(db, { name: 'Intro', blocks: [para('Hi')] }, 'user-1');
      const renamed = await updateEditorPattern(db, made.id, { name: 'Opening' });
      expect(renamed?.name).toBe('Opening');
      expect((await listEditorPatterns(db)).map((p) => p.name)).toEqual(['Opening']);
      expect(await deleteEditorPattern(db, made.id)).toBe(true);
      expect(await listEditorPatterns(db)).toEqual([]);
    } finally {
      close();
    }
  });
});

describe('pattern refusals are typed for the route (69)', () => {
  it('validation refusals throw PatternValidationError, not a bare Error', () => {
    expect(typeof PatternValidationError).toBe('function');
    expect(() => validatePatternInput({ name: '', blocks: [para('Hi')] })).toThrow(PatternValidationError);
    expect(() => validatePatternInput({ name: 'x', blocks: [{ type: 'nope' }] })).toThrow(PatternValidationError);
  });
});

describe('widgets stored-row salvage (69)', () => {
  it('refuses a links widget with no links on save', () => {
    expect(validateWidgets({ sidebar: [{ type: 'links', title: 'L', links: [] }] }).valid).toBe(false);
  });

  it('keeps the valid widgets when one stored widget is broken, instead of emptying both areas', async () => {
    const { db, close } = testDb();
    try {
      await seedSetting(db, 'widget_areas', JSON.stringify({
        sidebar: [
          { type: 'text', title: 'About', text: 'Hello' },
          { type: 'html', html: '<script>x</script>' },
          { type: 'links', title: 'Old empty links', links: [] },
        ],
        footer: [{ type: 'search', title: 'Find' }],
        nowhere: [{ type: 'search', title: 'Ghost' }],
      }));
      const areas = await getWidgetAreas(db);
      expect(areas.sidebar).toEqual([{ type: 'text', title: 'About', text: 'Hello' }]);
      expect(areas.footer).toEqual([{ type: 'search', title: 'Find' }]);
    } finally {
      close();
    }
  });
});

describe('pre-publish missing-alt list only names images that render (66)', () => {
  it('skips image, gallery and before/after pictures with no usable address', () => {
    const missing = findMissingAlt([
      { type: 'image', attrs: { src: '', alt: '' } },
      { type: 'image', attrs: { src: '   ', alt: '' } },
      { type: 'image', attrs: { alt: '' } },
      { type: 'image', attrs: { src: 'javascript:alert(1)', alt: '' } },
      { type: 'image', attrs: { src: '//evil.example/x.jpg', alt: '' } },
      { type: 'gallery', attrs: { images: [{ url: '', alt: '' }, { url: '/uploads/ok.jpg', alt: '' }] } },
      { type: 'beforeAfter', attrs: { beforeUrl: 'javascript:alert(1)', afterUrl: '/uploads/a.jpg', alt: '' } },
      { type: 'image', attrs: { src: '/uploads/real.jpg', alt: '' } },
    ]);
    expect(missing.map((m) => [m.blockIndex, m.kind])).toEqual([
      [5, 'gallery'],
      [7, 'image'],
    ]);
    expect(missing[0]!.label).toContain('Gallery image 2');
  });
});
