import { describe, it, expect, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { pageViewMiddleware } from '../../src/server/services/plugins/page-view.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

// Task 131 (server side): moving between a site's own pages is not a visit from
// another site. The page_view payload carries only { path, referrerHost, country }:
// no IP address, cookie, user agent or query string, and country is null unless
// the host/CDN in front of Mayo sends a two-letter code.

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const views: unknown[] = [];
pluginEngine.hooks.on('page_view', (payload) => void views.push(payload), 10, 'wave2-public-c-stats');
afterEach(() => {
  views.length = 0;
});

/** Runs one public page view through the middleware as Express would. */
async function visit(host: string, referer?: string): Promise<void> {
  const headers: Record<string, string> = { host, 'user-agent': BROWSER, ...(referer ? { referer } : {}) };
  const req = {
    method: 'GET',
    path: '/blog/hello',
    query: {},
    headers,
    get: (name: string) => headers[name.toLowerCase()],
  };
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    getHeader: () => 'text/html; charset=utf-8',
  });
  pageViewMiddleware()(req as never, res as never, () => undefined);
  res.emit('finish');
  await new Promise((r) => setTimeout(r, 20));
}

describe('visitor stats referrers (task 131)', () => {
  it('a link from the site itself is not a linking site', async () => {
    await visit('example.com', 'https://example.com/about');
    await visit('www.example.com', 'https://example.com/about');
    await visit('example.com', 'https://www.example.com/about');
    await visit('example.com:8443', 'https://example.com:8443/about');
    expect(views).toEqual([
      { path: '/blog/hello', referrerHost: null, country: null },
      { path: '/blog/hello', referrerHost: null, country: null },
      { path: '/blog/hello', referrerHost: null, country: null },
      { path: '/blog/hello', referrerHost: null, country: null },
    ]);
  });

  it('a link from another site still names that site, host only', async () => {
    await visit('example.com', 'https://News.Example.org/story?id=7');
    await visit('example.com', 'https://sub.example.com/landing');
    await visit('example.com');
    expect(views).toEqual([
      { path: '/blog/hello', referrerHost: 'news.example.org', country: null },
      { path: '/blog/hello', referrerHost: 'sub.example.com', country: null },
      { path: '/blog/hello', referrerHost: null, country: null },
    ]);
  });
});
