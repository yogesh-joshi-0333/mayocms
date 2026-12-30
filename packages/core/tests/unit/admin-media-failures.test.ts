import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteMediaAsset, patchMediaAsset } from '../../src/admin/components/MediaLibraryModal.js';

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe('media library shows a message when a save or delete fails', () => {
  it('patch returns the server message on a refusal', async () => {
    vi.stubGlobal('fetch', reply(403, { success: false, error: { message: 'No permission' } }));
    expect(await patchMediaAsset('a1', { altText: 'x' }, 'fallback')).toEqual({ error: 'No permission' });
  });

  it('patch falls back when the body is not JSON or the network fails', async () => {
    vi.stubGlobal('fetch', reply(502, '<html>bad gateway</html>'));
    expect(await patchMediaAsset('a1', {}, 'fallback')).toEqual({ error: 'fallback' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await patchMediaAsset('a1', {}, 'fallback')).toEqual({ error: 'fallback' });
  });

  it('patch returns the asset on success', async () => {
    vi.stubGlobal('fetch', reply(200, { success: true, data: { asset: { id: 'a1' } } }));
    expect(await patchMediaAsset('a1', {}, 'fallback')).toEqual({ asset: { id: 'a1' } });
  });

  it('delete returns null on success and a message on failure', async () => {
    vi.stubGlobal('fetch', reply(200, { success: true }));
    expect(await deleteMediaAsset('a1')).toBeNull();
    vi.stubGlobal('fetch', reply(409, { success: false, error: { message: 'File is in use' } }));
    expect(await deleteMediaAsset('a1')).toBe('File is in use');
    vi.stubGlobal('fetch', reply(500, ''));
    expect(await deleteMediaAsset('a1')).toBe('Failed to move the file to the trash.');
    expect(await deleteMediaAsset('a1', true)).toBe('Failed to delete the file forever.');
  });
});
