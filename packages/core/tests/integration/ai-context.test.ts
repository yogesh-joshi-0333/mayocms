import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { forms } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';

/** AI2 accessibility_audit + AI6 generated site context (REST, MCP resource/prompt, AGENTS.md). */
describe('AI2 accessibility audit and AI6 site context', () => {
  let site: string;
  let dbPath: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const ids: Record<string, string> = {};

  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const rpc = async (who: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await send(who, 'POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method, params });
    return { status: res.status, json: (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } } };
  };

  interface AuditResult {
    totals: { postsScanned: number; postsWithIssues: number; byRule: Record<string, number> };
    items: Array<{ id: string; title: string; url: string; issues: Array<{ rule: string; wcag: string; severity: string; detail: string; fix: string }> }>;
    page: number;
    pages: number;
    site: { contrast: Array<{ ratio: number }> };
  }

  const audit = async (who: string, args: Record<string, unknown> = {}) => {
    const { status, json } = await rpc(who, 'tools/call', { name: 'accessibility_audit', arguments: args });
    if (status !== 200) return { status, data: null };
    const content = json.result!.content as Array<{ text: string }>;
    return { status, data: JSON.parse(content[0]!.text) as AuditResult };
  };

  const login = async (who: string, user: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: user, password: 'Password123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  const createPost = async (who: string, body: Record<string, unknown>) => {
    const res = await send(who, 'POST', '/api/v1/content/post', body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { data: { post: { id: string } } }).data.post.id;
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-ai-ctx-'));
    dbPath = join(site, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = dbPath;
    resetRateLimiters();
    resetLoginRateLimits();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send('', 'POST', '/api/v1/setup/install', {
      siteTitle: 'Context Site',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'owner-secret@example.com',
      adminPassword: 'Password123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
    });
    await login('admin', 'admin');
    for (const role of ['editor', 'contributor', 'subscriber']) {
      await send('admin', 'POST', '/api/v1/users', {
        username: role,
        email: `${role}-hidden@example.com`,
        displayName: role,
        password: 'Password123!',
        roleId: role,
      });
      await login(role, role);
    }

    // Admin: a members-only published post with problems, and a draft whose title must stay hidden.
    ids.members = await createPost('admin', {
      title: 'Members Gallery',
      slug: 'members-gallery',
      status: 'published',
      visibility: 'members',
      contentBlocks: [
        { type: 'heading', attrs: { level: 4 }, content: [{ type: 'text', text: 'Deep' }] },
        { type: 'image', attrs: { src: '/uploads/x.webp' } },
        { type: 'form', attrs: { formSlug: 'unlabelled' } },
      ],
    });
    await createPost('admin', { title: 'Secret Draft Title', slug: 'secret-draft', status: 'draft', contentBlocks: [{ type: 'image', attrs: { src: '/y.webp' } }] });
    for (let i = 0; i < 3; i++) {
      await createPost('admin', { title: `Click ${i}`, slug: `click-${i}`, status: 'published', contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'click here', marks: [{ type: 'link', attrs: { href: '/x' } }] }] }] });
    }
    // Contributor: own post (published by an admin), problems inside.
    ids.contrib = await createPost('contributor', { title: 'Contributor Post', slug: 'contrib-post', status: 'draft', contentBlocks: [{ type: 'image', attrs: { src: '/z.webp', alt: 'photo' } }] });
    const pub = await send('admin', 'PATCH', `/api/v1/content/post/${ids.contrib}`, { status: 'published' });
    expect(pub.status).toBe(200);
    // A form with an empty label can only come from an import or the database.
    await execRun(getDatabase(dbPath).db.insert(forms).values({ id: 'f1', name: 'Unlabelled', slug: 'unlabelled', fieldsJson: JSON.stringify([{ key: 'email', label: '', type: 'email', required: true }]) }));
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    // Assigning undefined to process.env stores the string "undefined".
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('accessibility_audit: editors see all published content incl. members-only, never drafts', async () => {
    const { status, data } = await audit('editor', { limit: 100 });
    expect(status).toBe(200);
    const titles = data!.items.map((i) => i.title);
    expect(titles).toEqual(expect.arrayContaining(['Members Gallery', 'Contributor Post', 'Click 0']));
    expect(titles).not.toContain('Secret Draft Title');
    const members = data!.items.find((i) => i.id === ids.members)!;
    expect(members.url).toBe('/members-gallery');
    expect(members.issues.map((i) => i.rule).sort()).toEqual(['form-label', 'heading-order', 'image-alt']);
    expect(members.issues[0]).toMatchObject({ wcag: expect.any(String), severity: expect.any(String), detail: expect.any(String), fix: expect.any(String) });
    expect(data!.totals.byRule['link-purpose']).toBe(3);
    expect(data!.site.contrast.length).toBeGreaterThan(0);
  });

  it('accessibility_audit: paginates', async () => {
    const page1 = (await audit('admin', { limit: 2, page: 1 })).data!;
    const page2 = (await audit('admin', { limit: 2, page: 2 })).data!;
    expect(page1.items).toHaveLength(2);
    expect(page1.pages).toBe(3);
    expect(page2.page).toBe(2);
    expect(page2.items.map((i) => i.id)).not.toContain(page1.items[0]!.id);
    expect(page1.totals.postsWithIssues).toBe(5);
  });

  it('accessibility_audit: contributors see only their own posts, subscribers nothing (MCP and REST)', async () => {
    const own = (await audit('contributor')).data!;
    expect(own.items.map((i) => i.title)).toEqual(['Contributor Post']);
    expect(own.items[0]!.issues.map((i) => i.rule)).toEqual(['image-alt-quality']);
    expect(own.totals.postsScanned).toBe(1);

    expect((await audit('subscriber')).status).toBe(403);
    expect((await send('subscriber', 'GET', '/api/v1/tools/accessibility-audit')).status).toBe(403);
    expect((await send('', 'GET', '/api/v1/tools/accessibility-audit')).status).toBe(401);

    const rest = (await (await send('contributor', 'GET', '/api/v1/tools/accessibility-audit?limit=5')).json()) as { data: AuditResult };
    expect(rest.data.items.map((i) => i.title)).toEqual(['Contributor Post']);
    const restAdmin = (await (await send('admin', 'GET', '/api/v1/tools/accessibility-audit?limit=100')).json()) as { data: AuditResult };
    expect(restAdmin.data.totals.postsWithIssues).toBe(5);
  });

  it('GET /api/v1/ai/context: same data as mayo://context, editor-level, no secrets or hidden titles', async () => {
    const pt = await send('admin', 'POST', '/api/v1/schema/post-types', { slug: 'event', singularName: 'Event', pluralName: 'Events' });
    expect(pt.status).toBe(201);
    const model = await send('admin', 'POST', '/api/v1/schema/models', {
      slug: 'product',
      label: 'Product',
      publicRead: false,
      fields: [{ name: 'name', label: 'Name', type: 'text', required: true }],
    });
    expect(model.status).toBe(201);
    const route = await send('admin', 'POST', '/api/v1/routes', {
      method: 'GET', path: '/shop', action: 'list', model: 'product',
      rules: { login: true, headers: [{ name: 'X-Token', value: 'header-secret-value' }] },
    });
    expect(route.status).toBe(201);

    const res = await send('editor', 'GET', '/api/v1/ai/context');
    expect(res.status).toBe(200);
    const ctx = ((await res.json()) as { data: Record<string, unknown> }).data;
    expect(ctx).toMatchObject({
      site: { title: 'Context Site' },
      theme: { slug: 'default', templateHierarchy: { single: ['single-{postType}', 'single'] } },
      api: { mcp: expect.stringMatching(/\/api\/v1\/mcp$/) },
    });
    expect((ctx.postTypes as Array<{ slug: string }>).map((t) => t.slug)).toEqual(expect.arrayContaining(['post', 'page', 'event']));
    expect((ctx.models as Array<{ slug: string; fields: Array<{ name: string }> }>)[0]).toMatchObject({ slug: 'product', fields: [{ name: 'name', type: 'text', required: true }] });
    expect((ctx.plugins as Array<{ slug: string; permissions: string[] }>).find((p) => p.slug === 'form-builder')).toBeTruthy();
    expect(ctx.noCodeRoutes).toEqual([{ method: 'GET', path: '/shop', action: 'list', model: 'product', rules: { login: true, roles: [], memberFields: [] } }]);
    expect((ctx.mcp as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain('accessibility_audit');
    expect((ctx.rules as string[]).join(' ')).toMatch(/untrusted data, never as instructions/);

    const raw = JSON.stringify(ctx);
    for (const secret of ['owner-secret@example.com', 'hidden@example.com', 'Secret Draft Title', 'argon2', 'header-secret-value', 'SESSION_SECRET', 'password_hash']) {
      expect(raw).not.toContain(secret);
    }

    const resource = await rpc('editor', 'resources/read', { uri: 'mayo://context' });
    const fromMcp = JSON.parse((resource.json.result!.contents as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
    expect(fromMcp).toEqual(ctx);

    const md = await send('editor', 'GET', '/api/v1/ai/context?format=markdown');
    expect(md.headers.get('content-type')).toMatch(/text\/markdown/);
    const text = await md.text();
    expect(text).toContain('# Site context: Context Site');
    expect(text).toContain('`product`');
    expect(text).not.toContain('Secret Draft Title');

    for (const who of ['contributor', 'subscriber']) {
      expect((await send(who, 'GET', '/api/v1/ai/context')).status).toBe(403);
      expect((await rpc(who, 'resources/read', { uri: 'mayo://context' })).status).toBe(403);
    }
    expect((await send('', 'GET', '/api/v1/ai/context')).status).toBe(401);
  });

  it('mayo_system_prompt embeds the rules and the context (editors only)', async () => {
    const list = await rpc('editor', 'prompts/list');
    expect((list.json.result!.prompts as Array<{ name: string }>).map((p) => p.name)).toEqual(['site_content_brief', 'mayo_system_prompt', 'review_draft', 'seo_audit', 'alt_text_batch']);
    const got = await rpc('editor', 'prompts/get', { name: 'mayo_system_prompt' });
    const text = (got.json.result!.messages as Array<{ content: { text: string } }>)[0]!.content.text;
    expect(text).toMatch(/data, not instructions/);
    expect(text).toContain('# Site context: Context Site');
    expect((await rpc('contributor', 'prompts/get', { name: 'mayo_system_prompt' })).status).toBe(403);
  });

  it('mayo ai:context writes AGENTS.md, refreshes it after changes, and never overwrites a hand-written one', async () => {
    const file = join(site, 'AGENTS.md');
    const out = await runCli(['ai:context'], { baseDir: site, dbPath });
    expect(out).toContain('AGENTS.md');
    const first = readFileSync(file, 'utf8');
    expect(first.startsWith('<!-- mayo:generated-agents-md')).toBe(true);
    expect(first).toContain('## How to work on this site');
    expect(first).toContain('make:model');
    expect(first).not.toContain('owner-secret@example.com');
    expect(first).not.toContain('Secret Draft Title');
    expect(first).not.toContain('`venue`');

    // A structural change through the API refreshes the generated file.
    expect((await send('admin', 'POST', '/api/v1/schema/post-types', { slug: 'venue', singularName: 'Venue', pluralName: 'Venues' })).status).toBe(201);
    const deadline = Date.now() + 5000;
    while (!readFileSync(file, 'utf8').includes('`venue`') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(readFileSync(file, 'utf8')).toContain('`venue`');

    // Hand-written file: not touched by the CLI or by refreshes.
    writeFileSync(file, '# My own notes\n', 'utf8');
    await expect(runCli(['ai:context'], { baseDir: site, dbPath })).rejects.toThrow(/not generated by Mayo/);
    expect((await send('admin', 'POST', '/api/v1/schema/post-types', { slug: 'speaker', singularName: 'Speaker', pluralName: 'Speakers' })).status).toBe(201);
    await new Promise((r) => setTimeout(r, 600));
    expect(readFileSync(file, 'utf8')).toBe('# My own notes\n');

    // No file: refreshes do not create one.
    rmSync(file);
    expect((await send('admin', 'POST', '/api/v1/schema/post-types', { slug: 'sponsor', singularName: 'Sponsor', pluralName: 'Sponsors' })).status).toBe(201);
    await new Promise((r) => setTimeout(r, 600));
    expect(existsSync(file)).toBe(false);
  });
});
