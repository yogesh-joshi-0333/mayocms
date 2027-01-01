import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EditorialPanel, LOCK_HEARTBEAT_MS, RevisionCompare, blockPreview, compareLines, lockBanner,
} from '../../src/admin/editor/EditorialPanel.js';
import { ContentCalendar, calendarDays } from '../../src/admin/views/ContentCalendar.js';

// Batch A (tasks 57/70/71 + setup): the lifecycle APIs existed with no editor
// UI. These pin the daily-use wiring: lock warning, compare, assignment,
// scheduled change, scheduled calendar, setup test email.
describe('editorial panel helpers', () => {
  it('warns by name only when someone else holds the lock, heartbeat inside the 90s TTL', () => {
    expect(lockBanner({ displayName: 'Editor Two', mine: false })).toContain('Editor Two is editing this right now');
    expect(lockBanner({ displayName: 'Me', mine: true })).toBeNull();
    expect(lockBanner(null)).toBeNull();
    expect(LOCK_HEARTBEAT_MS).toBeLessThan(90_000);
    expect(LOCK_HEARTBEAT_MS).toBeGreaterThan(0);
  });

  it('previews block text without dumping raw JSON', () => {
    expect(blockPreview({ type: 'paragraph', attrs: { text: 'Hello world' } })).toBe('Hello world');
    expect(blockPreview({ type: 'heading', content: [{ type: 'text', text: 'Title' }] })).toBe('Title');
    expect(blockPreview({ type: 'image', attrs: { alt: 'A cat' } })).toBe('image: A cat');
    expect(blockPreview(undefined)).toBe('');
    expect(blockPreview({ type: 'paragraph', attrs: { text: 'x'.repeat(200) } }).length).toBeLessThanOrEqual(121);
  });

  it('turns a compare answer into readable lines, unchanged blocks left out', () => {
    const lines = compareLines({
      titleChanged: true,
      before: { title: 'Old' }, after: { title: 'New' },
      blocks: [
        { status: 'unchanged', index: 0, before: { type: 'paragraph', attrs: { text: 'same' } }, after: { type: 'paragraph', attrs: { text: 'same' } } },
        { status: 'changed', index: 1, before: { type: 'paragraph', attrs: { text: 'before' } }, after: { type: 'paragraph', attrs: { text: 'after' } } },
        { status: 'added', index: 2, after: { type: 'paragraph', attrs: { text: 'fresh' } } },
        { status: 'removed', index: 3, before: { type: 'paragraph', attrs: { text: 'gone' } } },
      ],
      fieldChanges: [{ field: 'excerpt', before: 'a', after: 'b' }],
      changedCount: 5,
    });
    expect(lines[0]).toContain('Title: "Old" → "New"');
    expect(lines.join('\n')).toContain('Changed: "before" → "after"');
    expect(lines.join('\n')).toContain('Added: "fresh"');
    expect(lines.join('\n')).toContain('Removed: "gone"');
    expect(lines.join('\n')).toContain('excerpt: "a" → "b"');
    expect(lines.join('\n')).not.toContain('same');
  });

  it('renders assignment and scheduled-change sections with labelled controls', () => {
    const html = renderToStaticMarkup(createElement(EditorialPanel, {
      postTypeSlug: 'post', postId: 'p1', timezone: 'Asia/Kolkata',
      current: { title: 'T', excerpt: '', seoTitle: '', seoDescription: '', contentBlocks: [] },
    }));
    expect(html).toContain('Assignment');
    expect(html).toContain('Scheduled change');
    expect(html).toContain('for="editorial-assignee"');
    expect(html).toContain('for="editorial-schedule-at"');
    // One review comments box, not two with the same field ids.
    expect(html.match(/id="editorial-review-comment"/g)).toHaveLength(1);
  });

  it('renders compare pickers including the current version', () => {
    const html = renderToStaticMarkup(createElement(RevisionCompare, {
      postTypeSlug: 'post', postId: 'p1',
      revisions: [{ id: 'r1', title: 'First', createdAt: '2026-12-01T00:00:00.000Z' }],
      formatDate: (iso: string) => iso.slice(0, 10),
    }));
    expect(html).toContain('Compare');
    expect(html).toContain('Current version');
    expect(html).toContain('2026-12-01');
  });
});

describe('scheduled calendar', () => {
  const items = [
    { id: 'a', title: 'Morning post', status: 'scheduled', publishedAt: '2027-01-05T04:30:00.000Z' }, // 10:00 IST
    { id: 'b', title: 'Late post', status: 'scheduled', publishedAt: '2027-01-05T20:00:00.000Z' }, // 01:30 IST next day
    { id: 'c', title: 'No date', status: 'scheduled', publishedAt: null },
  ];

  it('groups by the site time zone day, not UTC', () => {
    const days = calendarDays(2027, 0, items, 'Asia/Kolkata');
    const byDate = new Map(days.map((d) => [d.date, d.items.map((i) => i.id)]));
    expect(byDate.get('2027-01-05')).toEqual(['a']);
    expect(byDate.get('2027-01-06')).toEqual(['b']);
    expect(days).toHaveLength(42);
    expect(days[0]?.date).toBe('2026-12-27'); // Sunday-start grid
  });

  it('renders a month grid with the scheduled titles and month controls', () => {
    const html = renderToStaticMarkup(createElement(ContentCalendar, {
      items, timezone: 'Asia/Kolkata', initialMonth: '2027-01', onEditItem: () => {},
    }));
    expect(html).toContain('January 2027');
    expect(html).toContain('Morning post');
    expect(html).toContain('Previous month');
    expect(html).toContain('Next month');
  });
});

describe('wiring in the editor, list and setup wizard', () => {
  const read = (rel: string) => readFileSync(join(__dirname, '..', '..', rel), 'utf8');

  it('the post editor mounts the editorial panel and revision compare', () => {
    const editor = read('src/admin/views/PostEditorView.tsx');
    expect(editor).toContain('<EditorialPanel');
    expect(editor).toContain('<RevisionCompare');
  });

  it('the content list offers a calendar of scheduled items', () => {
    const list = read('src/admin/views/ContentListView.tsx');
    expect(list).toContain('<ContentCalendar');
    expect(list).toContain("status=scheduled");
  });

  it('the setup admin step can send a test email with the setup code', () => {
    const step = read('src/admin/setup/StepAdminUser.tsx');
    const wizard = read('src/admin/setup/SetupWizard.tsx');
    expect(step).toContain('Send a test email');
    expect(wizard).toContain('/api/v1/setup/test-mail');
    expect(wizard).toContain('X-Mayo-Setup-Token');
  });
});
