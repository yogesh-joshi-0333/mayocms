#!/usr/bin/env node
// Checks a live Mayo site from outside: the same list after every deployment, read only.
// Usage: node scripts/host-check.mjs <address> [--copies 20] [--json]
// Exit code 1 when anything fails. Stops on the first 429 (rate limit) so it never hammers a host.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const SECURITY_HEADERS = ['x-content-type-options', 'referrer-policy'];

/** Runs every check and returns [{ name, ok, detail }]. `fetchFn` is replaceable for tests. */
export async function checkHost(address, { fetchFn = fetch, copies = 20, timeoutMs = 20_000 } = {}) {
  const base = new URL(address.includes('://') ? address : `https://${address}`).origin;
  const rows = [];
  let limited = false;
  const started = Date.now();
  const get = async (path, init = {}) => {
    if (limited) return { status: 0, headers: new Headers(), text: '', error: 'stopped after 429' };
    try {
      const res = await fetchFn(base + path, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), ...init });
      if (res.status === 429) limited = true;
      return { status: res.status, headers: res.headers, text: await res.text(), error: res.status === 429 ? 'rate limited (429), stopped' : '' };
    } catch (error) {
      return { status: 0, headers: new Headers(), text: '', error: error instanceof Error ? error.message : String(error) };
    }
  };
  const add = (name, ok, detail = '') => rows.push({ name, ok: Boolean(ok), detail });
  const expectOk = (name, r, test = () => true) => add(name, !r.error && r.status === 200 && test(r), r.error || `HTTP ${r.status}`);

  expectOk('healthz', await get('/healthz'));
  const ready = await get('/readyz');
  expectOk('readyz', ready);
  const home = await get('/');
  expectOk('home', home, (r) => /<html/i.test(r.text));

  const sitemap = await get('/sitemap.xml');
  expectOk('sitemap', sitemap, (r) => r.text.includes('<urlset') || r.text.includes('<sitemapindex'));
  const urls = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => { try { return new URL(m[1]).pathname; } catch { return ''; } }).filter((p) => p && p !== '/' && !p.endsWith('.xml'));
  const post = urls.find((p) => p.split('/').filter(Boolean).length >= 2) ?? urls[0];
  const page = urls.find((p) => p !== post) ?? urls[0];
  if (page) expectOk(`page ${page}`, await get(page), (r) => /<html/i.test(r.text)); else add('page', false, 'no page in the sitemap');
  if (post) expectOk(`post ${post}`, await get(post), (r) => /<html/i.test(r.text)); else add('post', false, 'no post in the sitemap');

  expectOk('search', await get('/search?q=a'));
  expectOk('feed.xml', await get('/feed.xml'), (r) => r.text.includes('<rss') || r.text.includes('<feed'));
  expectOk('security.txt', await get('/.well-known/security.txt'), (r) => /^Contact:/im.test(r.text));
  const missing = await get('/__mayo-check-missing-page');
  add('404 page', !missing.error && missing.status === 404, missing.error || `HTTP ${missing.status}`);
  expectOk('robots.txt', await get('/robots.txt'), (r) => /user-agent/i.test(r.text));
  expectOk('admin', await get('/admin/'), (r) => /<html/i.test(r.text));

  const asset = /(?:src|href)="((?:\/[^"/][^"]*)\.(?:css|js|webp|png|jpg|svg)(?:\?[^"]*)?)"/i.exec(home.text)?.[1];
  if (asset) expectOk(`asset ${asset.split('?')[0]}`, await get(asset)); else add('asset', false, 'no asset linked from the home page');

  const missingHeaders = SECURITY_HEADERS.filter((h) => !home.headers.get(h));
  if (base.startsWith('https://') && !home.headers.get('strict-transport-security')) missingHeaders.push('strict-transport-security');
  const csp = home.headers.get('content-security-policy') ?? '';
  if (!/script-src[^;]*'self'/.test(csp)) missingHeaders.push("content-security-policy script-src 'self'");
  const framing = home.headers.get('x-frame-options') || /frame-ancestors/i.test(home.headers.get('content-security-policy') ?? '');
  if (!framing) missingHeaders.push('x-frame-options or CSP frame-ancestors');
  add('security headers', !home.error && !missingHeaders.length, missingHeaders.length ? `missing: ${missingHeaders.join(', ')}` : 'ok');

  // The setup call must be refused for a visitor without the setup code.
  const setup = await get('/api/v1/setup/check-code', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: '{}' });
  add('setup closed', !setup.error && [401, 403, 404, 410].includes(setup.status), setup.error || `HTTP ${setup.status}`);

  // Copies that differ show as different pages for the same address. Compare only the visible text, so request ids
  // or nonces in the markup do not count as a difference.
  if (!limited) {
    const bodies = await Promise.all(Array.from({ length: copies }, () => get('/')));
    const hashes = new Set(bodies.map((b) => createHash('sha256').update(b.text.replace(/\s+/g, ' ').replace(/nonce="[^"]*"/g, '').replace(/<script[\s\S]*?<\/script>/g, '')).digest('hex').slice(0, 12)));
    const failed = bodies.filter((b) => b.status !== 200).length;
    add(`${copies} visits equal`, failed === 0 && hashes.size === 1, failed ? `${failed} failed visits${limited ? ' (rate limited)' : ''}` : `${hashes.size} different page(s)`);
  } else add(`${copies} visits equal`, false, 'skipped: rate limited');

  add('finished within a minute', Date.now() - started < 60_000, `${Math.round((Date.now() - started) / 1000)}s`);
  return rows;
}

export function formatRows(rows) {
  const width = Math.max(...rows.map((r) => r.name.length));
  return rows.map((r) => `${r.ok ? 'ok  ' : 'FAIL'}  ${r.name.padEnd(width)}  ${r.detail}`).join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const copiesAt = args.indexOf('--copies');
  const copies = copiesAt >= 0 ? Math.min(50, Math.max(2, Number(args[copiesAt + 1]) || 20)) : 20;
  const address = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--copies');
  if (!address) {
    console.error('Usage: node scripts/host-check.mjs <address> [--copies 20] [--json]');
    process.exit(2);
  }
  const rows = await checkHost(address, { copies });
  console.log(args.includes('--json') ? JSON.stringify({ address, ok: rows.every((r) => r.ok), rows }, null, 2) : formatRows(rows));
  process.exitCode = rows.every((r) => r.ok) ? 0 : 1;
}
