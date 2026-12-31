import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript file outside the package
import { checkHost } from '../../../../scripts/host-check.mjs';

type Row = { name: string; ok: boolean; detail: string };

function fakeSite(options: { broken?: string; differ?: boolean; setupOpen?: boolean } = {}) {
  let n = 0;
  const secure = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'strict-transport-security': 'max-age=31536000', 'content-security-policy': "default-src 'self'; script-src 'self'; frame-ancestors 'none'" };
  return async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const path = u.pathname;
    if (path === options.broken) return new Response('boom', { status: 500 });
    const html = (body: string, headers = {}) => new Response(`<html><body>${body}</body></html>`, { status: 200, headers });
    if (path === '/readyz' || path === '/healthz') return new Response('{"ok":true}', { status: 200 });
    if (path === '/feed.xml') return new Response('<rss version="2.0"><channel></channel></rss>');
    if (path === '/.well-known/security.txt') return new Response('Contact: mailto:security@x.test\n');
    if (path === '/') return html(`<link href="/assets/a.css">home${options.differ ? n++ : ''}`, secure);
    if (path === '/sitemap.xml') return new Response('<urlset><url><loc>https://x.test/</loc></url><url><loc>https://x.test/about</loc></url><url><loc>https://x.test/blog/hello</loc></url></urlset>');
    if (path === '/about' || path === '/blog/hello' || path === '/search' || path === '/admin/') return html(path);
    if (path === '/robots.txt') return new Response('User-agent: *');
    if (path === '/assets/a.css') return new Response('a{}');
    if (path === '/api/v1/setup/check-code') return new Response('{}', { status: options.setupOpen ? 200 : 403 });
    void init;
    return new Response('nope', { status: 404 });
  };
}
const failing = (rows: Row[]) => rows.filter((r) => !r.ok).map((r) => r.name);

describe('host-check', () => {
  it('passes on a healthy site and only reads', async () => {
    const methods: string[] = [];
    const base = fakeSite();
    const rows: Row[] = await checkHost('x.test', { copies: 5, fetchFn: async (u: string, i?: RequestInit) => (methods.push(i?.method ?? 'GET'), base(u, i)) });
    expect(failing(rows)).toEqual([]);
    expect(methods.filter((m) => m !== 'GET')).toEqual(['POST']); // only the refused setup probe
  });

  it('fails when one page is broken, when copies differ, and when setup is open', async () => {
    expect(failing(await checkHost('https://x.test', { copies: 3, fetchFn: fakeSite({ broken: '/blog/hello' }) }))).toEqual(['post /blog/hello']);
    expect(failing(await checkHost('https://x.test', { copies: 3, fetchFn: fakeSite({ differ: true }) }))).toContain('3 visits equal');
    expect(failing(await checkHost('https://x.test', { copies: 3, fetchFn: fakeSite({ setupOpen: true }) }))).toEqual(['setup closed']);
  });

  it('stops after a 429 instead of sending more requests', async () => {
    let calls = 0;
    const rows: Row[] = await checkHost('https://x.test', { copies: 20, fetchFn: async () => (calls++, new Response('', { status: 429 })) });
    expect(calls).toBe(1);
    expect(rows.some((r) => !r.ok)).toBe(true);
  });
});
