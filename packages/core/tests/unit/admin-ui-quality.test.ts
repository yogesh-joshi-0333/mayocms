import { describe, expect, it, vi } from 'vitest';
import { runOnce } from '../../src/admin/components/BusyButton.js';
import { matchesSearch } from '../../src/admin/components/AdminList.js';
import { fetchMediaPage } from '../../src/admin/media-api.js';
import { plainErrorMessage } from '../../src/admin/ui.js';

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
});
