import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { countryOfHeaders } from '../../src/server/services/plugins/page-view.js';

// Task 131 (server side): Page Counts groups a linking host as search /
// social / other site / direct, and counts the visitor's country only when
// the host/CDN in front of Mayo sends a two-letter code. A social lookalike
// (facebook.com.evil.com, pinterest.evil.com) is another site, not social.
// No IP address or cookie is ever read or stored.

const require = createRequire(import.meta.url);
const plugin = require('../../../../free-plugins/mayo-page-counts/index.cjs') as {
  register: (ctx: unknown) => void;
};

type Row = { id: number; day: string; kind: string; item: string; views: number };
type View = { path: string; referrerHost: string | null; country?: string | null };

function harness() {
  const rows: Row[] = [];
  const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>();
  let nextId = 1;
  let onView: ((view: View) => Promise<void>) | undefined;
  const ctx = {
    models: {
      list: async (_model: string, query: { where: Record<string, string> }) => {
        const items = rows.filter((row) =>
          Object.entries(query.where).every(([key, value]) => {
            if (key.endsWith('.gte')) return String(row[key.slice(0, -4) as keyof Row]) >= value;
            if (key.endsWith('.lt')) return String(row[key.slice(0, -3) as keyof Row]) < value;
            return String(row[key as keyof Row]) === value;
          }),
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
    createRouter: () => ({
      get: (path: string, handler: (req: unknown, res: unknown) => Promise<void>) => {
        routes.set(path, handler);
      },
    }),
    mountApiRouter: () => undefined,
  };
  plugin.register(ctx);
  if (!onView) throw new Error('plugin did not register a page_view handler');
  const handler = onView;
  return {
    rows,
    routes,
    visit: async (view: View): Promise<string> => {
      const before = new Map(rows.filter((r) => r.kind === 'source').map((r) => [r.item, r.views]));
      await handler(view);
      const changed = rows.filter((r) => r.kind === 'source' && r.views !== (before.get(r.item) ?? 0));
      expect(changed).toHaveLength(1);
      return changed[0]!.item;
    },
  };
}

describe('visitor stats social grouping (task 131)', () => {
  it('groups real social addresses, subdomains and country variants included, as social', async () => {
    const { visit } = harness();
    const socialHosts = [
      'facebook.com',
      'www.facebook.com',
      'm.facebook.com',
      'facebook.com:8443',
      'instagram.com',
      'twitter.com',
      'x.com',
      'linkedin.com',
      'www.linkedin.com',
      'youtube.com',
      'm.youtube.com',
      'youtu.be',
      'tiktok.com',
      'www.tiktok.com',
      'pinterest.com',
      'pinterest.co.uk',
      'pinterest.de',
      'reddit.com',
      'old.reddit.com',
      'whatsapp.com',
      'telegram.org',
      't.me',
      'threads.net',
    ];
    for (const host of socialHosts) {
      expect(await visit({ path: '/blog/hello', referrerHost: host }), host).toBe('social');
    }
  });

  it('does not group lookalike hosts as social', async () => {
    const { visit } = harness();
    const lookalikes = [
      'facebook.com.evil.com',
      'm.facebook.com.evil.com',
      'evilfacebook.com',
      'facebook.evil.com',
      'instagram.com.example.org',
      'x.com.evil.com',
      'notx.com',
      'youtube.com.example.org',
      'youtu.be.evil.com',
      'pinterest.evil.com',
      'pinterest.com.evil.com',
      'pinterest.evil.co.uk',
      'reddit.com.evil.com',
      't.me.evil.com',
      'telegram.org.evil.com',
      'threads.net.evil.com',
      'linkedin.com.evil.co.uk',
      'news.example.org',
    ];
    for (const host of lookalikes) {
      expect(await visit({ path: '/blog/hello', referrerHost: host }), host).toBe('other site');
    }
    expect(await visit({ path: '/blog/hello', referrerHost: null })).toBe('direct');
  });
});

describe('visitor country from the host header only (task 131)', () => {
  it('reads a two-letter code from a CDN header, never an address', () => {
    expect(countryOfHeaders({ 'cf-ipcountry': 'IN' })).toBe('IN');
    expect(countryOfHeaders({ 'cf-ipcountry': 'in' })).toBe('IN');
    expect(countryOfHeaders({ 'x-vercel-ip-country': 'DE' })).toBe('DE');
    expect(countryOfHeaders({ 'cloudfront-viewer-country': 'GB' })).toBe('GB');
    // Unknown / Tor / junk give nothing, and a later real header still counts.
    expect(countryOfHeaders({ 'cf-ipcountry': 'XX' })).toBeNull();
    expect(countryOfHeaders({ 'cf-ipcountry': 'T1' })).toBeNull();
    expect(countryOfHeaders({ 'cf-ipcountry': 'IND' })).toBeNull();
    expect(countryOfHeaders({ 'cf-ipcountry': 'I1' })).toBeNull();
    expect(countryOfHeaders({})).toBeNull();
    expect(countryOfHeaders({ 'cf-ipcountry': 'XX', 'x-vercel-ip-country': 'DE' })).toBe('DE');
    expect(countryOfHeaders({ 'cf-ipcountry': ['FR', 'DE'] })).toBe('FR');
  });

  it('counts views by country, ignores junk codes, and serves the report route', async () => {
    const { rows, routes, visit } = harness();
    await visit({ path: '/a', referrerHost: null, country: 'IN' });
    await visit({ path: '/b', referrerHost: null, country: 'IN' });
    await visit({ path: '/c', referrerHost: null, country: 'de' });
    await visit({ path: '/d', referrerHost: null, country: 'XX' });
    await visit({ path: '/e', referrerHost: null, country: null });
    await visit({ path: '/f', referrerHost: null });
    const countries = rows.filter((r) => r.kind === 'country');
    expect(countries.map((r) => [r.item, r.views]).sort()).toEqual([
      ['DE', 1],
      ['IN', 2],
    ]);

    const handler = routes.get('/countries');
    expect(handler).toBeDefined();
    let answer: unknown;
    await handler!({}, { json: (v: unknown) => { answer = v; } });
    expect(answer).toEqual([
      { id: 'IN', item: 'IN', views: 2 },
      { id: 'DE', item: 'DE', views: 1 },
    ]);
  });
});
