import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllItems } from '../../src/admin/fetch-all.js';

afterEach(() => vi.unstubAllGlobals());

describe('fetchAllItems', () => {
  it('reads every page, so a picker offers item 101 too', async () => {
    const all = Array.from({ length: 250 }, (_, i) => i);
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      const q = new URL(url, 'http://x').searchParams;
      const [limit, page] = [Number(q.get('limit')), Number(q.get('page'))];
      return Response.json({ data: { items: all.slice((page - 1) * limit, page * limit) }, meta: { pagination: { totalPages: Math.ceil(all.length / limit) } } });
    });
    expect(await fetchAllItems('/api/list?summary=1')).toEqual(all);
    expect(asked).toEqual(['/api/list?summary=1&limit=100&page=1', '/api/list?summary=1&limit=100&page=2', '/api/list?summary=1&limit=100&page=3']);
  });

  it('keeps what it has when a page fails', async () => {
    vi.stubGlobal('fetch', async (url: string) => (url.includes('page=1') ? Response.json({ data: { items: ['a'] }, meta: { pagination: { totalPages: 2 } } }) : new Response('', { status: 500 })));
    expect(await fetchAllItems('/api/list')).toEqual(['a']);
  });
});
