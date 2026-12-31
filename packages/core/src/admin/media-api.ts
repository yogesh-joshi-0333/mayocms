/**
 * @module admin/media-api.ts
 * @description Requests of the media library: one page of files, and bulk actions that return their reason when refused.
 */

export const MEDIA_PAGE_SIZE = 48;

export interface MediaPage<T> {
  items: T[];
  hasMore: boolean;
}

/** One page of the library. Throws with the server's reason when the answer is an error. */
export async function fetchMediaPage<T = { id: string }>(
  fetchFn: typeof fetch,
  query: { search: string; folder: string; page: number; unused?: boolean; trashed?: boolean; type?: string; sort?: string; limit?: number }
): Promise<MediaPage<T>> {
  const params = new URLSearchParams({ limit: String(query.limit ?? MEDIA_PAGE_SIZE), page: String(query.page) });
  if (query.search.trim()) params.set('search', query.search.trim());
  if (query.folder) params.set('folder', query.folder);
  if (query.unused) params.set('unused', '1');
  if (query.trashed) params.set('trashed', '1');
  if (query.type) params.set('type', query.type);
  if (query.sort) params.set('sort', query.sort);
  const res = await fetchFn(`/api/v1/media?${params.toString()}`);
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: { items: T[]; pagination?: { page: number; totalPages: number } };
    error?: { message?: string };
  };
  if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to load media library.');
  const pagination = json.data.pagination;
  return { items: json.data.items, hasMore: pagination ? pagination.page < pagination.totalPages : false };
}

/** A bulk action (delete, alt text). Returns null when it worked, otherwise the reason to show. */
export async function bulkMediaRequest(fetchFn: typeof fetch, url: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return json.error?.message ?? 'Could not complete this action. Nothing was changed.';
  } catch {
    return 'Could not complete this action. Check your connection and try again.';
  }
}
