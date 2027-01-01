import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CONTENT_LIST_SORTS, ContentListPager, ContentListUnreachable, bulkActionsFor, bulkRequestBody, contentListQuery, contentListSearch, contentListState, contentRowActions, createLatestGate, nextContentSort, parseContentListSearch, savedViewQuery, stateFromSavedView, toggleSelection } from '../../src/admin/views/ContentListView.js';

const noop = () => {};

// Scan B20: the admin content list asked for the newest 50 posts only and had no next page.
describe('admin content list pages through every post (scan B20)', () => {
  it('asks the API for the chosen page', () => {
    const params = new URLSearchParams(contentListQuery('draft', '  hello ', 3));
    expect(params.get('page')).toBe('3');
    expect(params.get('status')).toBe('draft');
    expect(params.get('search')).toBe('hello');
    expect(Number(params.get('limit'))).toBeGreaterThan(0);
  });

  it('asks for the short list rows (no text blocks)', () => {
    expect(new URLSearchParams(contentListQuery('all', '', 1)).get('summary')).toBe('1');
  });

  it('leaves out an empty search', () => {
    expect(new URLSearchParams(contentListQuery('all', '   ', 1)).has('search')).toBe(false);
  });

  it('shows the page position and a working next button on page 1 of 3', () => {
    const html = renderToStaticMarkup(createElement(ContentListPager, { page: 1, totalPages: 3, total: 120, onPage: noop }));
    expect(html).toContain('Page 1 of 3');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Previous/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Next/);
  });

  it('disables next on the last page', () => {
    const html = renderToStaticMarkup(createElement(ContentListPager, { page: 3, totalPages: 3, total: 120, onPage: noop }));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Next/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Previous/);
  });

  it('renders nothing when everything fits on one page', () => {
    expect(renderToStaticMarkup(createElement(ContentListPager, { page: 1, totalPages: 1, total: 5, onPage: noop }))).toBe('');
  });

  it('says Mayo cannot be reached instead of "No posts yet" when loading failed (U41)', () => {
    expect(contentListState({ loading: false, loadFailed: true, count: 0 })).toBe('unreachable');
    expect(contentListState({ loading: false, loadFailed: false, count: 0 })).toBe('empty');
    expect(contentListState({ loading: true, loadFailed: false, count: 0 })).toBe('loading');
    expect(contentListState({ loading: false, loadFailed: false, count: 2 })).toBe('table');
    const html = renderToStaticMarkup(createElement(ContentListUnreachable, { onRetry: noop }));
    expect(html).toContain('Your content is safe');
    expect(html).toContain('Try again');
    expect(html).not.toContain('No posts yet');
  });

  it('offers only the row buttons a role may use', () => {
    expect(contentRowActions('published', { canEdit: true, canDelete: true, canCreate: true })).toEqual({ edit: true, restore: false, remove: true, duplicate: true });
    expect(contentRowActions('trash', { canEdit: true, canDelete: true, canCreate: true })).toEqual({ edit: false, restore: true, remove: true, duplicate: false });
    expect(contentRowActions('draft', { canEdit: false, canDelete: false, canCreate: false })).toEqual({ edit: false, restore: false, remove: false, duplicate: false });
    expect(contentRowActions('trash', { canEdit: false, canDelete: true, canCreate: true })).toEqual({ edit: false, restore: false, remove: true, duplicate: false });
    // Duplicating needs create, not edit: a creator who may not edit still gets it outside the trash.
    expect(contentRowActions('draft', { canEdit: false, canDelete: false, canCreate: true }).duplicate).toBe(true);
  });

  it('an old answer never wins over a newer request', () => {
    const gate = createLatestGate();
    const first = gate.start();
    const second = gate.start();
    expect(gate.isLatest(first)).toBe(false);
    expect(gate.isLatest(second)).toBe(true);
  });
});

// Phase 4 (#53/#54/#56): sort, URL query-string state and bulk actions in the admin list.
describe('admin content list sort, URL state and bulk bar', () => {
  it('sends the chosen sort to the API', () => {
    const params = new URLSearchParams(contentListQuery('all', '', 1, 'title-asc'));
    expect(params.get('sort')).toBe('title');
    expect(params.get('order')).toBe('asc');
    const plain = new URLSearchParams(contentListQuery('all', '', 1));
    expect(plain.has('sort')).toBe(false);
  });

  it('reads list state from the address and writes it back, defaults left out', () => {
    expect(parseContentListSearch('?status=draft&search=hi&page=3&sort=title-asc')).toEqual({ status: 'draft', search: 'hi', page: 3, sort: 'title-asc', perPage: 50, visibility: '', sticky: '', from: '', to: '' });
    expect(parseContentListSearch('')).toEqual({ status: 'all', search: '', page: 1, sort: 'createdAt-desc', perPage: 50, visibility: '', sticky: '', from: '', to: '' });
    expect(parseContentListSearch('?status=bogus&page=-2&sort=nope')).toEqual({ status: 'all', search: '', page: 1, sort: 'createdAt-desc', perPage: 50, visibility: '', sticky: '', from: '', to: '' });
    expect(contentListSearch({ status: 'all', search: '', page: 1, sort: 'createdAt-desc', perPage: 50, visibility: '', sticky: '', from: '', to: '' })).toBe('');
    expect(contentListSearch({ status: 'trash', search: 'x y', page: 2, sort: 'title-desc', perPage: 50, visibility: '', sticky: '', from: '', to: '' })).toBe('?status=trash&search=x+y&page=2&sort=title-desc');
    // Pressing the "Updated" title starts with the oldest change, so that order must be allowed.
    expect(parseContentListSearch('?sort=updatedAt-asc').sort).toBe('updatedAt-asc');
    const state = { status: 'pending', search: 'a', page: 4, sort: 'updatedAt-desc' as const, perPage: 20 as const, visibility: 'members', sticky: '1' as const, from: '2026-01-01', to: '2026-01-31' };
    expect(parseContentListSearch(contentListSearch(state))).toEqual(state);
  });

  it('offers only the bulk actions a role may use', () => {
    expect(bulkActionsFor({ canEdit: true, canDelete: true }).map((a) => a.value)).toEqual(['publish', 'unpublish', 'archive', 'unarchive', 'pending', 'private', 'restore', 'stick', 'unstick', 'visibility:public', 'visibility:members', 'duplicate', 'embeds-on', 'embeds-off', 'embeds-default', 'trash', 'delete']);
    expect(bulkActionsFor({ canEdit: true, canDelete: false }).map((a) => a.value)).toEqual(['publish', 'unpublish', 'archive', 'unarchive', 'pending', 'private', 'restore', 'stick', 'unstick', 'visibility:public', 'visibility:members', 'duplicate', 'embeds-on', 'embeds-off', 'embeds-default']);
    expect(bulkRequestBody('visibility:members', ['a'])).toEqual({ action: 'visibility', ids: ['a'], visibility: 'members' });
    expect(bulkRequestBody('embeds-on', ['a'])).toEqual({ action: 'embeds', ids: ['a'], embedsClickToLoad: true });
    expect(bulkRequestBody('publish', ['a'])).toEqual({ action: 'publish', ids: ['a'] });
    expect(bulkActionsFor({ canEdit: false, canDelete: true }).map((a) => a.value)).toEqual(['trash', 'delete']);
    expect(bulkActionsFor({ canEdit: false, canDelete: false })).toEqual([]);
    // Only what changes at least one selected row.
    const all = { canEdit: true, canDelete: true };
    const values = (statuses: string[]) => bulkActionsFor(all, statuses).map((a) => a.value);
    expect(values(['trash', 'trash'])).toEqual(['restore', 'delete']);
    expect(values(['published'])).toContain('unpublish');
    for (const useless of ['publish', 'unarchive', 'restore']) expect(values(['published'])).not.toContain(useless);
    expect(values(['published', 'draft'])).toEqual(expect.arrayContaining(['publish', 'unpublish']));
  });

  it('toggles row selection without duplicates', () => {
    expect(toggleSelection([], 'a', true)).toEqual(['a']);
    expect(toggleSelection(['a'], 'a', true)).toEqual(['a']);
    expect(toggleSelection(['a', 'b'], 'a', false)).toEqual(['b']);
  });
});

describe('every content sort is reachable from a column title', () => {
  it('pressing Date from the default order gives oldest first, then newest again', () => {
    expect(nextContentSort('createdAt-desc', 'createdAt')).toBe('createdAt-asc');
    expect(nextContentSort('createdAt-asc', 'createdAt')).toBe('createdAt-desc');
  });

  it('pressing Published gives recently published, and its reverse is allowed', () => {
    expect(CONTENT_LIST_SORTS).toContain('publishedAt-asc');
    expect(parseContentListSearch('?sort=publishedAt-asc').sort).toBe('publishedAt-asc');
    expect(nextContentSort('publishedAt-asc', 'publishedAt')).toBe('publishedAt-desc');
    expect(nextContentSort('createdAt-desc', 'publishedAt')).toBe('publishedAt-asc');
  });

  it('a third press on another title returns to the default order', () => {
    expect(nextContentSort('title-asc', 'title')).toBe('title-desc');
    expect(nextContentSort('title-desc', 'title')).toBe('createdAt-desc');
    expect(nextContentSort('updatedAt-desc', 'updatedAt')).toBe('createdAt-desc');
  });
});

// Task 56 leftovers: visibility/sticky/date filters and saved views in the admin list.
describe('admin content list filters and saved views', () => {
  it('keeps visibility, sticky and date filters in the address, dropping bad values', () => {
    const state = parseContentListSearch('?visibility=members&sticky=1&from=2026-01-01&to=2026-01-31');
    expect(state).toMatchObject({ visibility: 'members', sticky: '1', from: '2026-01-01', to: '2026-01-31' });
    expect(parseContentListSearch(contentListSearch(state))).toEqual(state);
    expect(parseContentListSearch('?visibility=secret&sticky=maybe&from=not-a-date&to=2026-13-01'))
      .toMatchObject({ visibility: '', sticky: '', from: '', to: '' });
    // A backwards range is dropped whole, never sent to the API to be refused.
    expect(parseContentListSearch('?from=2026-02-01&to=2026-01-01')).toMatchObject({ from: '', to: '' });
  });

  it('sends the extra filters to the API only when set', () => {
    const params = new URLSearchParams(contentListQuery('all', '', 1, 'createdAt-desc', 50, { visibility: 'password', sticky: '0', from: '2026-01-01', to: '' }));
    expect(params.get('visibility')).toBe('password');
    expect(params.get('sticky')).toBe('0');
    expect(params.get('from')).toBe('2026-01-01');
    expect(params.has('to')).toBe(false);
    const plain = new URLSearchParams(contentListQuery('all', '', 1));
    for (const key of ['visibility', 'sticky', 'from', 'to']) expect(plain.has(key)).toBe(false);
  });

  it('turns the current list into a saved-view query the server accepts', () => {
    expect(savedViewQuery({ status: 'draft', search: ' hi ', page: 3, sort: 'title-asc', perPage: 20, visibility: 'members', sticky: '1', from: '2026-01-01', to: '' }))
      .toEqual({ status: 'draft', search: 'hi', sort: 'title', order: 'asc', limit: '20', visibility: 'members', sticky: '1', from: '2026-01-01' });
    // Even the plain list saves: the server needs at least one filter.
    expect(Object.keys(savedViewQuery(parseContentListSearch(''))).length).toBeGreaterThan(0);
  });

  it('applies a saved view back to list state, ignoring values the list cannot show', () => {
    expect(stateFromSavedView({ status: 'draft', sort: '-title', limit: '20', sticky: 'true', visibility: 'members', from: '2026-01-01', search: 'hi' }))
      .toEqual({ status: 'draft', search: 'hi', page: 1, sort: 'title-desc', perPage: 20, visibility: 'members', sticky: '1', from: '2026-01-01', to: '' });
    expect(stateFromSavedView({ status: 'bogus', sort: 'menuOrder', order: 'desc', limit: '999', sticky: 'maybe' }))
      .toMatchObject({ status: 'all', sort: 'menuOrder-asc', perPage: 50, sticky: '' });
    const state = { status: 'pending', search: 'a', page: 1, sort: 'updatedAt-desc' as const, perPage: 100 as const, visibility: 'public', sticky: '0' as const, from: '', to: '2026-12-31' };
    expect(stateFromSavedView(savedViewQuery(state))).toEqual(state);
  });
});
