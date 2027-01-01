import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { runOnce } from '../../src/admin/components/BusyButton.js';
import { PasswordInput } from '../../src/admin/components/PasswordInput.js';
import { matchesSearch } from '../../src/admin/components/AdminList.js';
import { fetchMediaPage } from '../../src/admin/media-api.js';
import { plainErrorMessage } from '../../src/admin/ui.js';
import { adminDate, adminDateTime, setAdminDates } from '../../src/admin/admin-dates.js';
import { OWN_ORDER, flattenTerms, termCompare } from '../../src/admin/taxonomy-tree.js';
import { commentsListQuery } from '../../src/admin/views/CommentsView.js';
import { usersListQuery } from '../../src/admin/views/UsersView.js';

describe('admin UI quality', () => {
  it('a second click while an action runs does nothing, and a failure frees the button', async () => {
    const running = { current: false };
    const busy: boolean[] = [];
    let finish = () => {};
    const action = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = runOnce(running, action, (b) => busy.push(b));
    await runOnce(running, action, (b) => busy.push(b));
    expect(action).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(busy).toEqual([true, false]);

    await expect(runOnce(running, () => Promise.reject(new Error('no')), () => {})).rejects.toThrow('no');
    expect(running.current).toBe(false);
  });

  it('never shows a JSON parser message to the user', () => {
    for (const raw of [
      `Unexpected token '<', "<html>" is not valid JSON`,
      'Unexpected end of JSON input',
      "Failed to execute 'json' on 'Response'",
      "JSON Parse error: Unrecognized token '<'",
    ]) {
      expect(plainErrorMessage(new Error(raw), 'Could not load the list.')).toBe('Could not load the list.');
    }
    expect(plainErrorMessage(new Error('This name is already used.'), 'x')).toBe('This name is already used.');
    // The server's own plain sentence about a broken file is kept, not hidden.
    expect(plainErrorMessage(new Error('The sample content file is not valid JSON.'), 'Could not use the sample content.')).toBe(
      'The sample content file is not valid JSON.',
    );
  });

  it('list search finds every typed word in any order and ignores case', () => {
    expect(matchesSearch('', 'Anything')).toBe(true);
    expect(matchesSearch('  builder FORM ', 'Form Builder', null)).toBe(true);
    expect(matchesSearch('form shop', 'Form Builder', undefined)).toBe(false);
  });

  it('the media library asks the server for the chosen type and order', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { items: [] } })));
    await fetchMediaPage(fetchFn as unknown as typeof fetch, { search: '', folder: '', page: 1, type: 'image', sort: 'size' });
    const url = String((fetchFn.mock.calls as unknown[][])[0]![0]);
    expect(url).toContain('type=image');
    expect(url).toContain('sort=size');
  });

  it('the user list sends every filter it shows', () => {
    const q = usersListQuery({ page: 2, perPage: 20, search: ' ann ', role: 'editor', sort: 'name:desc' });
    expect(Object.fromEntries(q)).toEqual({ page: '2', perPage: '20', search: 'ann', role: 'editor', sort: 'name', order: 'desc' });
  });

  it('the comment list sends its search and order', () => {
    const q = commentsListQuery({ status: 'all', page: 1, perPage: 50, search: 'hello', sort: 'oldest' });
    expect(Object.fromEntries(q)).toEqual({ status: 'all', page: '1', perPage: '50', search: 'hello', sort: 'oldest' });
  });

  it('terms keep the chosen order when asked, with children under their parent', () => {
    const terms = [
      { id: 'z', name: 'Zebra', slug: 'z', parentId: null },
      { id: 'a', name: 'Apple', slug: 'a', parentId: null, postCount: 5 },
      { id: 'c', name: 'Child', slug: 'c', parentId: 'z' },
    ];
    const ids = (sort: Parameters<typeof termCompare>[0]) => flattenTerms(terms, termCompare(sort)).map((t) => t.term.id);
    expect(ids(OWN_ORDER)).toEqual(['z', 'c', 'a']);
    expect(ids({ field: 'name', direction: 'asc' })).toEqual(['a', 'z', 'c']);
    expect(ids({ field: 'posts', direction: 'desc' })).toEqual(['a', 'z', 'c']);
    expect(flattenTerms(terms).map((t) => t.term.id)).toEqual(['a', 'z', 'c']);
  });

  it('a password field hides its text and has a labelled show button', () => {
    const html = renderToStaticMarkup(createElement(PasswordInput, { id: 'x', autoComplete: 'new-password' }));
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-label="Show password"');
  });

  it('dates follow the time zone and format of the site', () => {
    setAdminDates({ timezone: 'Asia/Kolkata', dateFormat: 'YYYY-MM-DD' });
    expect(adminDateTime('2026-12-31T20:00:00.000Z')).toBe('2027-01-01 01:30');
    expect(adminDate('2026-12-31T20:00:00.000Z')).toBe('2027-01-01');
    setAdminDates({});
  });
});
