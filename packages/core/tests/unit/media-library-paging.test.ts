import { describe, it, expect } from 'vitest';
import { fetchMediaPage, bulkMediaRequest } from '../../src/admin/media-api.js';

// 60 files, newest first, served 48 per page like GET /api/v1/media.
const all = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}` }));
const fakeServer = (async (input: string) => {
  const url = new URL(input, 'http://x');
  const page = Number(url.searchParams.get('page') ?? '1');
  const limit = Number(url.searchParams.get('limit') ?? '24');
  const items = all.slice((page - 1) * limit, page * limit);
  return new Response(JSON.stringify({ success: true, data: { items, pagination: { total: all.length, page, limit, totalPages: Math.ceil(all.length / limit) } } }), { status: 200 });
}) as unknown as typeof fetch;

describe('media library paging', () => {
  it('reaches the oldest of 60 files with "load more"', async () => {
    const first = await fetchMediaPage(fakeServer, { search: '', folder: '', page: 1 });
    expect(first.items).toHaveLength(48);
    expect(first.hasMore).toBe(true);
    const second = await fetchMediaPage(fakeServer, { search: '', folder: '', page: 2 });
    expect(second.items.map((i) => i.id)).toContain('m59');
    expect(second.hasMore).toBe(false);
  });
  it('sends the search and the folder', async () => {
    let seen = '';
    const spy = (async (u: string) => { seen = u; return new Response(JSON.stringify({ success: true, data: { items: [], pagination: { total: 0, page: 1, limit: 48, totalPages: 0 } } })); }) as unknown as typeof fetch;
    await fetchMediaPage(spy, { search: ' cat ', folder: 'f1', page: 3 });
    expect(seen).toContain('search=cat');
    expect(seen).toContain('folder=f1');
    expect(seen).toContain('page=3');
  });
});

describe('bulk media actions say why they failed', () => {
  const refuse = (async () => new Response(JSON.stringify({ success: false, error: { message: 'You may not delete files of others.' } }), { status: 403 })) as unknown as typeof fetch;
  it('returns the reason of a refused bulk delete', async () => {
    expect(await bulkMediaRequest(refuse, '/api/v1/media/bulk-delete', { ids: ['a'] })).toBe('You may not delete files of others.');
  });
  it('returns a plain sentence when the answer has no reason, and null on success', async () => {
    const broken = (async () => new Response('oops', { status: 500 })) as unknown as typeof fetch;
    expect(await bulkMediaRequest(broken, '/api/v1/media/bulk-alt', { ids: ['a'] })).toMatch(/could not/i);
    const ok = (async () => new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch;
    expect(await bulkMediaRequest(ok, '/api/v1/media/bulk-alt', { ids: ['a'] })).toBeNull();
  });
});
