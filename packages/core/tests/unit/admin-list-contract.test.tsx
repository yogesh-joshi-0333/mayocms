import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BulkBar,
  PageSizeSelect,
  SortableHeader,
  bulkResultSummary,
  canSelectAllMatching,
  nextSort,
  parsePageSize,
} from '../../src/admin/components/AdminList.js';
import { contentListQuery, contentListSearch, parseContentListSearch } from '../../src/admin/views/ContentListView.js';

const noop = () => {};

// Task 54: one shared list contract — page sizes, sortable headers that
// announce their state, select-all-matching, per-item bulk reasons.
describe('shared admin list contract (task 54)', () => {
  it('only accepts the shared page sizes', () => {
    expect(parsePageSize('20')).toBe(20);
    expect(parsePageSize(100)).toBe(100);
    expect(parsePageSize('37')).toBe(50);
    expect(parsePageSize(null)).toBe(50);
    const html = renderToStaticMarkup(createElement(PageSizeSelect, { value: 50, onChange: noop }));
    expect(html).toContain('20 per page');
    expect(html).toContain('50 per page');
    expect(html).toContain('100 per page');
  });

  it('keeps the page size in the content list address and query', () => {
    expect(parseContentListSearch('?perPage=20').perPage).toBe(20);
    expect(parseContentListSearch('?perPage=999').perPage).toBe(50);
    const state = parseContentListSearch('?perPage=100&status=draft');
    expect(contentListSearch(state)).toContain('perPage=100');
    expect(contentListSearch(parseContentListSearch(''))).toBe('');
    expect(new URLSearchParams(contentListQuery('all', '', 1, 'title-asc', 20)).get('limit')).toBe('20');
  });

  it('sortable headers announce aria-sort and clicking flips direction', () => {
    const html = renderToStaticMarkup(createElement('table', null,
      createElement('thead', null, createElement('tr', null,
        createElement(SortableHeader, {
          field: 'title', label: 'Title',
          sort: { field: 'title', direction: 'asc' as const }, onSort: noop,
        }),
        createElement(SortableHeader, {
          field: 'updatedAt', label: 'Updated',
          sort: { field: 'title', direction: 'asc' as const }, onSort: noop,
        })))));
    expect(html).toContain('aria-sort="ascending"');
    expect(html.match(/aria-sort/g)).toHaveLength(1);
    expect(nextSort({ field: 'title', direction: 'asc' }, 'title')).toEqual({ field: 'title', direction: 'desc' });
    // A third press goes back to the list's own order.
    expect(nextSort({ field: 'title', direction: 'desc' }, 'title', { field: 'createdAt', direction: 'desc' })).toEqual({ field: 'createdAt', direction: 'desc' });
    expect(nextSort({ field: 'title', direction: 'desc' }, 'updatedAt')).toEqual({ field: 'updatedAt', direction: 'asc' });
  });

  it('bulk summary names every failure reason with its count', () => {
    expect(bulkResultSummary([{ id: '1', ok: true }, { id: '2', ok: true }])).toBe('2 done.');
    expect(bulkResultSummary([
      { id: '1', ok: true },
      { id: '2', ok: false, error: 'Not found.' },
      { id: '3', ok: false, error: 'Not found.' },
      { id: '4', ok: false, error: 'You can only change your own content.' },
    ])).toBe('1 done, 3 failed (Not found. ×2; You can only change your own content.).');
  });

  it('select-all-matching is offered only for a fully selected page with more matching', () => {
    expect(canSelectAllMatching(['a', 'b'], ['a', 'b'], 30)).toBe(true);
    expect(canSelectAllMatching(['a'], ['a', 'b'], 30)).toBe(false);
    expect(canSelectAllMatching(['a', 'b'], ['a', 'b'], 2)).toBe(false);
    const html = renderToStaticMarkup(createElement(BulkBar, {
      selectedCount: 50, total: 250,
      actions: [{ value: 'trash', label: 'Move to trash' }],
      action: 'trash', onAction: noop, onApply: noop, onClear: noop,
      onSelectAllMatching: noop,
    }));
    expect(html).toContain('Select the first 200 of 250 matching (most at a time)');
    expect(html).toContain('50 selected');
    // Nothing is chosen for the person: Apply waits for an action.
    const bar = (action: string) => renderToStaticMarkup(createElement(BulkBar, {
      selectedCount: 1, total: 1, actions: [{ value: 'publish', label: 'Publish' }], action, onAction: noop, onApply: noop, onClear: noop,
    }));
    expect(bar('')).toMatch(/<button[^>]*(?:aria-disabled="true"|disabled="")/);
    expect(bar('restore')).toMatch(/<button[^>]*(?:aria-disabled="true"|disabled="")/);
    expect(bar('publish')).not.toMatch(/<button[^>]*(?:aria-disabled="true"|disabled="")/);
  });
});
