import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { checkOneLink, externalUrl, getLinkReport, replaceLinkEverywhere, runExternalLinkCheck, type ProbeFn } from '../../src/server/services/content/link-checker.js';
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
    expect(seen.sort()).toEqual(['10.0.0.5', 'dead.example', 'ok.example']);
    expect(report.broken.map((b) => b.url)).toEqual(['https://dead.example/x']);
    const dead = report.broken.find((b) => b.url === 'https://dead.example/x')!;
    expect(dead.posts.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
    expect((await getLinkReport(conn.db))?.broken).toHaveLength(1);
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
