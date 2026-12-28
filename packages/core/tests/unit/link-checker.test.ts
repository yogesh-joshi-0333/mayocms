import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { checkOneLink, enqueueLinkCheck, externalUrl, getLinkReport, isSafeReplaceTarget, replaceLinkEverywhere, runExternalLinkCheck, type ProbeFn } from '../../src/server/services/content/link-checker.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

const doc = (...hrefs: string[]) =>
  JSON.stringify([{ type: 'paragraph', content: hrefs.map((h) => ({ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: h } }] })) }]);

describe('externalUrl', () => {
  it('only accepts other sites over http(s)', () => {
    expect(externalUrl('https://a.example/x#top', 'https://me.example')?.toString()).toBe('https://a.example/x');
    expect(externalUrl('https://me.example/x', 'https://me.example')).toBeNull();
    expect(externalUrl('/about', null)).toBeNull();
    expect(externalUrl('mailto:a@b.c', null)).toBeNull();
    expect(externalUrl('javascript:alert(1)', null)).toBeNull();
  });
});

describe('checkOneLink', () => {
  it('uses GET when HEAD is refused and follows redirects', async () => {
    const calls: string[] = [];
    const probe: ProbeFn = async (u, m) => {
      calls.push(`${m} ${u.pathname}`);
      if (u.pathname === '/a') return m === 'HEAD' ? { status: 405 } : { status: 301, location: '/b' };
      return { status: 200 };
    };
    expect(await checkOneLink(new URL('https://x.example/a'), probe)).toEqual({ status: 'ok', httpStatus: 200 });
    expect(calls).toEqual(['HEAD /a', 'GET /a', 'HEAD /b']);
  });
  it('reports 404 as broken and a private address as blocked without requesting it', async () => {
    expect((await checkOneLink(new URL('https://x.example/gone'), async () => ({ status: 404 }))).status).toBe('broken');
    const blocked = await checkOneLink(new URL('http://127.0.0.1/admin'));
    expect(blocked.status).toBe('blocked');
    const meta = await checkOneLink(new URL('http://169.254.169.254/latest'));
    expect(meta.status).toBe('blocked');
  });
  it('does not loop forever on redirects', async () => {
    const r = await checkOneLink(new URL('https://x.example/'), async () => ({ status: 302, location: '/' }));
    expect(r.status).toBe('broken');
  });
});

describe.skipIf(!onSqlite)('weekly check and replace everywhere', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-links-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup() {
    const conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    const raw = requireSqlite(conn);
    raw.pragma('foreign_keys = OFF');
    const ins = raw.prepare("INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id, status) VALUES (?, 'post', ?, ?, ?, 'u1', ?)");
    ins.run('p1', 'One', 'one', doc('https://dead.example/x', 'https://ok.example/y', '/inside'), 'published');
    ins.run('p2', 'Two', 'two', doc('https://dead.example/x', 'http://10.0.0.5/secret'), 'draft');
    ins.run('p3', 'Trash', 'three', doc('https://dead.example/x'), 'trash');
    return conn;
  }

  it('checks each outside address once, never requests private ones, stores the report', async () => {
    const conn = setup();
    const seen: string[] = [];
    const probe: ProbeFn = async (u) => {
      seen.push(u.hostname);
      return { status: u.hostname === 'dead.example' ? 404 : 200 };
    };
    const report = await runExternalLinkCheck(conn.db, { probe, delayMs: 0 });
    expect(report.checked).toBe(3);
    expect(seen.sort()).toEqual(['dead.example', 'ok.example']);
    expect(report.broken.map((b) => b.url)).toEqual(['http://10.0.0.5/secret', 'https://dead.example/x']);
    expect(report.broken[0]?.status).toBe('blocked');
    const dead = report.broken.find((b) => b.url === 'https://dead.example/x')!;
    expect(dead.posts.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
    expect((await getLinkReport(conn.db))?.broken).toHaveLength(2);
    conn.close();
  });

  it('the real probe never contacts a private address', async () => {
    const conn = setup();
    const report = await runExternalLinkCheck(conn.db, { delayMs: 0, maxLinks: 50, probe: undefined });
    const priv = report.broken.find((b) => b.url.includes('10.0.0.5'));
    expect(priv?.status).toBe('blocked');
    conn.close();
  }, 30000);

  it('replace shows the pages first and only rewrites when apply is true', async () => {
    const conn = setup();
    const preview = await replaceLinkEverywhere(conn.db, 'https://dead.example/x', 'https://new.example/x', false);
    expect(preview.applied).toBe(false);
    expect(preview.posts.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
    expect((await replaceLinkEverywhere(conn.db, 'https://dead.example/x', 'https://new.example/x', false)).links).toBe(2);
    const done = await replaceLinkEverywhere(conn.db, 'https://dead.example/x', 'https://new.example/x', true);
    expect(done.links).toBe(2);
    const after = await replaceLinkEverywhere(conn.db, 'https://dead.example/x', 'https://new.example/x', false);
    expect(after.links).toBe(0);
    const raw = requireSqlite(conn);
    expect((raw.prepare("SELECT content_blocks FROM posts WHERE id='p3'").get() as { content_blocks: string }).content_blocks).toContain('dead.example');
    conn.close();
  });
});

describe('link checker hardening (task 68 completion)', () => {
  it('strips credentials from checked and stored addresses', () => {
    expect(externalUrl('https://user:secret@a.example/x#top', null)?.toString()).toBe('https://a.example/x');
  });

  it('never probes private, loopback or localhost addresses, even after a redirect', async () => {
    const seen: string[] = [];
    const probe: ProbeFn = async (u) => { seen.push(u.hostname); return { status: 302, location: 'http://127.0.0.1/admin' }; };
    expect((await checkOneLink(new URL('http://10.0.0.5/secret'), probe)).status).toBe('blocked');
    expect((await checkOneLink(new URL('http://localhost:3000/admin'), probe)).status).toBe('blocked');
    const redir = await checkOneLink(new URL('https://x.example/go'), probe);
    expect(redir.status).toBe('blocked');
    expect(seen).toEqual(['x.example']);
  });

  it('treats rate limits and server errors as temporary, not broken', async () => {
    for (const status of [408, 429, 500, 502, 503]) {
      const r = await checkOneLink(new URL('https://x.example/'), async () => ({ status }));
      expect(r.status).toBe('error');
      expect(r.httpStatus).toBe(status);
    }
    expect((await checkOneLink(new URL('https://x.example/'), async () => ({ status: 410 }))).status).toBe('broken');
  });

  it('names a redirect loop as a loop', async () => {
    const r = await checkOneLink(new URL('https://x.example/a'), async (u) => ({ status: 302, location: u.pathname === '/a' ? '/b' : '/a' }));
    expect(r.status).toBe('broken');
    expect(r.detail).toContain('loop');
  });

  it('only accepts safe replacement targets', () => {
    for (const ok of ['https://new.example/x', '/about', 'mailto:a@b.c', 'tel:+123']) expect(isSafeReplaceTarget(ok)).toBe(true);
    for (const bad of ['//evil.example/x', '/\\evil.example', 'javascript:alert(1)', 'https://user:secret@x.example/', 'https://x.example/a b', 'data:text/html,x', '']) {
      expect(isSafeReplaceTarget(bad)).toBe(false);
    }
  });
});

describe.skipIf(!onSqlite)('link report v2', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-links2-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup() {
    const conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    const raw = requireSqlite(conn);
    raw.pragma('foreign_keys = OFF');
    const ins = raw.prepare("INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, author_id, status) VALUES (?, 'post', ?, ?, ?, 'u1', ?)");
    ins.run('p1', 'One', 'one', doc('https://dead.example', '/no-such-page'), 'published');
    ins.run('p2', 'Two', 'two', doc('https://ok.example/y#frag'), 'published');
    return conn;
  }

  it('includes broken internal links and rotates through truncated runs', async () => {
    const conn = setup();
    const probe: ProbeFn = async (u) => ({ status: u.hostname === 'dead.example' ? 404 : 200 });
    const first = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(first.total).toBe(2);
    expect(first.truncated).toBe(true);
    expect(first.nextOffset).toBe(1);
    expect(first.internal.count).toBe(1);
    expect(first.internal.items[0]?.href).toBe('/no-such-page');
    const second = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(second.nextOffset).toBe(0);
    const urls = [...first.broken, ...second.broken].map((b) => b.url);
    expect(urls).toContain('https://dead.example/');
    conn.close();
  });

  it('keeps broken links from earlier capped runs until they are rechecked', async () => {
    const conn = setup();
    let deadStatus = 404;
    const probe: ProbeFn = async (u) => ({ status: u.hostname === 'dead.example' ? deadStatus : 200 });
    const first = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(first.broken.map((b) => b.url)).toEqual(['https://dead.example/']);
    // The next capped run only reaches the other address; the broken one was
    // not rechecked, so it must stay in the report (with current page titles).
    const raw = requireSqlite(conn);
    raw.prepare("UPDATE posts SET title = 'One renamed' WHERE id = 'p1'").run();
    const second = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(second.checked).toBe(1);
    expect(second.broken.map((b) => b.url)).toEqual(['https://dead.example/']);
    expect(second.broken[0]?.posts).toEqual([{ id: 'p1', title: 'One renamed' }]);
    expect((await getLinkReport(conn.db))?.broken.map((b) => b.url)).toEqual(['https://dead.example/']);
    // Once rotation reaches it again and it works, it leaves the report.
    deadStatus = 200;
    const third = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(third.broken).toEqual([]);
    conn.close();
  });

  it('a temporary error on recheck does not clear a previously broken link', async () => {
    const conn = setup();
    let deadStatus = 404;
    const probe: ProbeFn = async (u) => ({ status: u.hostname === 'dead.example' ? deadStatus : 200 });
    const first = await runExternalLinkCheck(conn.db, { probe, delayMs: 0 });
    expect(first.broken[0]?.status).toBe('broken');
    deadStatus = 503;
    const second = await runExternalLinkCheck(conn.db, { probe, delayMs: 0 });
    expect(second.broken).toHaveLength(1);
    expect(second.broken[0]?.url).toBe('https://dead.example/');
    expect(second.broken[0]?.status).toBe('broken');
    expect(second.broken[0]?.httpStatus).toBe(404);
    expect(second.broken[0]?.detail).toContain('temporary');
    conn.close();
  });

  it('drops a retained link once it is removed from content, even before recheck', async () => {
    const conn = setup();
    const probe: ProbeFn = async (u) => ({ status: u.hostname === 'dead.example' ? 404 : 200 });
    const first = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(first.broken.map((b) => b.url)).toEqual(['https://dead.example/']);
    const raw = requireSqlite(conn);
    raw.prepare("UPDATE posts SET content_blocks = ? WHERE id = 'p1'").run(doc('https://aaa.example/', '/no-such-page'));
    const second = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(second.broken.map((b) => b.url)).not.toContain('https://dead.example/');
    conn.close();
  });

  it('retention never resurrects a working link or duplicates a finding', async () => {
    const conn = setup();
    const raw = requireSqlite(conn);
    const entry = { url: 'https://dead.example/', status: 'broken', httpStatus: 404, posts: [] };
    raw.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('link_check_report', ?)").run(
      JSON.stringify({
        checkedAt: '2026-12-01T00:00:00.000Z', checked: 1, total: 2, truncated: true, nextOffset: 0,
        broken: [entry, entry, { url: 'https://ok.example/y', status: 'ok', posts: [] }],
      })
    );
    const probe: ProbeFn = async (u) => ({ status: u.hostname === 'dead.example' ? 404 : 200 });
    const report = await runExternalLinkCheck(conn.db, { probe, delayMs: 0, maxLinks: 1 });
    expect(report.broken.map((b) => b.url)).toEqual(['https://dead.example/']);
    conn.close();
  });

  it('replace matches the reported address against stored spellings', async () => {
    const conn = setup();
    // Report normalises https://dead.example to https://dead.example/ ; stored href has no slash.
    const preview = await replaceLinkEverywhere(conn.db, 'https://dead.example/', 'https://new.example/', false);
    expect(preview.links).toBe(1);
    const frag = await replaceLinkEverywhere(conn.db, 'https://ok.example/y', 'https://new.example/y', false);
    expect(frag.links).toBe(1);
    conn.close();
  });

  it('reads old and malformed stored reports safely', async () => {
    const conn = setup();
    const raw = requireSqlite(conn);
    const set = raw.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('link_check_report', ?)");
    set.run(JSON.stringify({ checkedAt: '2026-12-01T00:00:00.000Z', checked: 5, truncated: false, broken: [{ url: 'https://x.example/', status: 'broken', posts: [] }] }));
    const old = await getLinkReport(conn.db);
    expect(old?.total).toBe(5);
    expect(old?.internal.count).toBe(0);
    set.run(JSON.stringify({ checkedAt: 42, broken: 'nope' }));
    expect(await getLinkReport(conn.db)).toBeNull();
    set.run('not json');
    expect(await getLinkReport(conn.db)).toBeNull();
    conn.close();
  });

  it('does not queue a second check while one is due or running, but a future weekly job does not block', async () => {
    const conn = setup();
    expect(await enqueueLinkCheck(conn.db)).toBe(true);
    expect(await enqueueLinkCheck(conn.db)).toBe(false);
    const raw = requireSqlite(conn);
    raw.prepare("UPDATE background_jobs SET run_at = ? WHERE type = 'links:check'").run(new Date(Date.now() + 7 * 864e5).toISOString());
    expect(await enqueueLinkCheck(conn.db)).toBe(true);
    conn.close();
  });
});

describe('deeply nested stored blocks', () => {
  it('collects hrefs iteratively instead of overflowing the stack', async () => {
    const { collectInternalHrefs } = await import('../../src/server/services/ai/mcp-analysis.js');
    type N = { type: string; content?: N[]; marks?: Array<{ type: string; attrs: { href: string } }> };
    let deep: N = { type: 'text', marks: [{ type: 'link', attrs: { href: '/deep' } }] };
    for (let i = 0; i < 20_000; i++) deep = { type: 'blockquote', content: [deep] };
    const hrefs: string[] = [];
    collectInternalHrefs([deep], hrefs);
    expect(hrefs).toEqual(['/deep']);
  });

  it('extracts search text from deeply nested blocks', async () => {
    const { extractPlainTextFromBlocks } = await import('../../src/server/services/content/search-service.js');
    const json = `${'{"type":"blockquote","content":['.repeat(20_000)}{"type":"text","text":"bottom"}${']}'.repeat(20_000)}`;
    expect(extractPlainTextFromBlocks(`[${json}]`)).toBe('bottom');
  });
});
