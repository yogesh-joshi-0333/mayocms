import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

// Task 131 (server side): Page Counts groups a linking host as search / social /
// other site / direct. Search engines use many country addresses (google.co.uk,
// google.de, cn.bing.com), so those must group as search — but a lookalike host
// that merely starts with, or contains, a search name (google.com.example.org,
// evilgoogle.com, bing.evil.com) is another site, not a search engine. The
// payload is still only { path, referrerHost }: no IP or cookie is involved.

const require = createRequire(import.meta.url);
const plugin = require('../../../../free-plugins/mayo-page-counts/index.cjs') as {
  register: (ctx: unknown) => void;
};

type Row = { id: number; day: string; kind: string; item: string; views: number };

/** Registers the plugin against an in-memory model store; returns a visit helper. */
function harness() {
  const rows: Row[] = [];
  let nextId = 1;
  let onView: ((view: { path: string; referrerHost: string | null }) => Promise<void>) | undefined;
  const ctx = {
    models: {
      list: async (_model: string, query: { where: Record<string, string> }) => {
        const items = rows.filter((row) =>
          Object.entries(query.where).every(([key, value]) => String(row[key as keyof Row]) === value),
        );
        return { items, total: items.length };
      },
      create: async (_model: string, data: Omit<Row, 'id'>) => {
        rows.push({ id: nextId++, ...data });
      },
      update: async (_model: string, id: string, data: Partial<Row>) => {
        const row = rows.find((r) => String(r.id) === id);
        if (row) Object.assign(row, data);
      },
      delete: async () => undefined,
    },
    options: { get: async () => undefined },
    hooks: {
      on: (_name: string, handler: typeof onView) => {
        onView = handler;
      },
    },
    schedules: { every: () => undefined },
    createRouter: () => ({ get: () => undefined }),
    mountApiRouter: () => undefined,
  };
  plugin.register(ctx);
  if (!onView) throw new Error('plugin did not register a page_view handler');
  const handler = onView;
  /** One visit from `referrerHost`; returns the source group it was counted under. */
  return async (referrerHost: string | null): Promise<string> => {
    const before = new Map(rows.filter((r) => r.kind === 'source').map((r) => [r.item, r.views]));
    await handler({ path: '/blog/hello', referrerHost });
    const changed = rows.filter((r) => r.kind === 'source' && r.views !== (before.get(r.item) ?? 0));
    expect(changed).toHaveLength(1);
    return changed[0]!.item;
  };
}

describe('visitor stats search grouping (task 131)', () => {
  it('groups real search addresses, country variants included, as search', async () => {
    const visit = harness();
    const searchHosts = [
      'google.com',
      'www.google.com',
      'google.co.uk',
      'www.google.co.uk',
      'google.de',
      'google.com.au',
      'google.co.in',
      'google.cat',
      'maps.google.com',
      'bing.com',
      'www.bing.com',
      'cn.bing.com',
      'duckduckgo.com',
      'html.duckduckgo.com',
      'search.yahoo.com',
      'yahoo.co.uk',
      'search.brave.com',
      'ecosia.org',
      'yandex.ru',
      'yandex.com.tr',
      'baidu.com',
      'm.baidu.com',
      'startpage.com',
      'qwant.com',
      'google.com:8443',
      'google.com.',
    ];
    for (const host of searchHosts) {
      expect(await visit(host), host).toBe('search');
    }
  });

  it('does not group lookalike hosts as search', async () => {
    const visit = harness();
    const lookalikes = [
      'google.com.example.org',
      'google.example.org',
      'google.evil.com',
      'evilgoogle.com',
      'notgoogle.com',
      'google.com.evil.com',
      'foo.google.com.evil.com',
      'google.evil.co.uk',
      'google.co.de',
      'google.xyz',
      'bing.com.example.org',
      'evilbing.com',
      'bing.evil.com',
      'cn.bing.com.evil.com',
      'duckduckgo.com.evil.com',
      'yahoo.com.example.org',
      'search.yahoo.com.evil.com',
      'yandex.ru.evil.com',
      'brave.com.evil.com',
      'news.example.org',
    ];
    for (const host of lookalikes) {
      expect(await visit(host), host).toBe('other site');
    }
    expect(await visit(null)).toBe('direct');
  });
});
