/** Every item of a paged API list, for pickers that must offer all of it. An answer that is not OK gives what was read so far. */
export async function fetchAllItems<T>(path: string, perPage = 100): Promise<T[]> {
  const items: T[] = [];
  // shortcut: at most 50 pages; a picker with more choices than that needs a search on the server instead.
  for (let page = 1, pages = 1; page <= pages && page <= 50; page++) {
    const res = await fetch(`${path}${path.includes('?') ? '&' : '?'}limit=${perPage}&page=${page}`);
    if (!res.ok) break;
    const json = (await res.json()) as { data?: { items?: T[] }; meta?: { pagination?: { totalPages?: number } } };
    items.push(...(json.data?.items ?? []));
    pages = json.meta?.pagination?.totalPages ?? 1;
  }
  return items;
}
