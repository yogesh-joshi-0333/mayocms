import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('MCP tools follow the same content rules as the admin API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let contribCookie: string;
  let editorCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-mcp-perm-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Roles Test',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginAdmin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginAdmin.headers.get('set-cookie'));

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'contrib1',
        email: 'contrib1@example.com',
        displayName: 'Contributor One',
        password: 'Password123!',
        roleId: 'contributor',
      }),
    });

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'editor1',
        email: 'editor1@example.com',
        displayName: 'Editor One',
        password: 'Password123!',
        roleId: 'editor',
      }),
    });

    const loginContrib = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'contrib1', password: 'Password123!' }),
    });
    contribCookie = extractCookie(loginContrib.headers.get('set-cookie'));

    const loginEditor = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor1', password: 'Password123!' }),
    });
    editorCookie = extractCookie(loginEditor.headers.get('set-cookie'));

    // These tests are about role rules on direct MCP writes (the default AI policy makes proposals).
    await fetch(`${baseUrl}/api/v1/ai/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: JSON.stringify({ site: 'direct' }),
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** A post published by a person: AI writes that visitors would see wait for approval. */
  const publish = async (title: string) => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: JSON.stringify({ title, slug: title.toLowerCase().replaceAll(' ', '-'), status: 'published', contentBlocks: [] }),
    });
    const json = (await res.json()) as { data: { id?: string; post?: { id: string } } };
    return json.data.id ?? json.data.post!.id;
  };

  const mcp = async (cookie: string, name: string, args: Record<string, unknown>) => {
    const res = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: baseUrl },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    return { isError: json.result.isError === true, text: json.result.content[0]?.text ?? '' };
  };

  it('exposes an authenticated site-context resource and content prompt', async () => {
    const rpc = async (method: string, params: Record<string, unknown> = {}) => {
      const res = await fetch(`${baseUrl}/api/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return await res.json() as { result: Record<string, unknown> };
    };
    const resources = await rpc('resources/list');
    expect((resources.result.resources as Array<{ uri: string }>)[0]?.uri).toBe('mayo://context');
    const context = await rpc('resources/read', { uri: 'mayo://context' });
    const text = ((context.result.contents as Array<{ text: string }>)[0]?.text ?? '');
    expect(JSON.parse(text)).toMatchObject({ site: { title: 'Roles Test' }, api: { mcp: expect.stringMatching(/\/api\/v1\/mcp$/) } });
    const prompts = await rpc('prompts/list');
    expect((prompts.result.prompts as Array<{ name: string }>)[0]?.name).toBe('site_content_brief');
  });

  it('a contributor cannot publish or edit other people\'s posts through MCP', async () => {
    const published = await mcp(contribCookie, 'create_post', { title: 'Sneaky', status: 'published' });
    expect(published.isError).toBe(true);
    expect(published.text).toMatch(/cannot publish/i);

    const draft = await mcp(contribCookie, 'create_post', { title: 'My draft', status: 'draft' });
    expect(draft.isError).toBe(false);
    const draftId = (JSON.parse(draft.text) as { id: string }).id;
    const promote = await mcp(contribCookie, 'update_post', { id: draftId, status: 'published' });
    expect(promote.isError).toBe(true);

    const adminId = await publish('Admin news');
    const hijack = await mcp(contribCookie, 'update_post', { id: adminId, title: 'Hacked' });
    expect(hijack.isError).toBe(true);
    expect(hijack.text).toMatch(/own content/i);
  });

  it('MCP edits keep revisions and the search index like the admin API', async () => {
    const id = await publish('Original headline');
    const edited = await mcp(editorCookie, 'update_post', { id, title: 'Zebrafish headline' });
    expect(edited.isError).toBe(false);
    // Even in direct mode a change to a live post is only proposed; it happens when a person approves it.
    const proposalId = (JSON.parse(edited.text) as { proposal: { id: string } }).proposal.id;
    const approved = await fetch(`${baseUrl}/api/v1/ai/proposals/${proposalId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: '{}',
    });
    expect(approved.status).toBe(200);

    const revs = (await (await fetch(`${baseUrl}/api/v1/content/post/${id}/revisions`, { headers: { Cookie: adminCookie } })).json()) as {
      data: { items: Array<{ title: string }> };
    };
    expect(revs.data.items.map((r) => r.title)).toContain('Original headline');

    const search = (await (await fetch(`${baseUrl}/api/v1/search?q=Zebrafish`)).json()) as { data: { items: Array<{ id: string }> } };
    expect(search.data.items.map((i) => i.id)).toContain(id);
  });
  it('site analysis, context and media listing need editor-level access, not just a subscriber app password', async () => {
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'sub1', email: 'sub1@example.com', displayName: 'Sub', password: 'Password123!', roleId: 'subscriber' }),
    });
    const loginSub = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sub1', password: 'Password123!' }),
    });
    const subCookie = extractCookie(loginSub.headers.get('set-cookie'));
    const created = (await (await fetch(`${baseUrl}/api/v1/auth/app-passwords`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, Origin: baseUrl },
      body: JSON.stringify({ name: 'agent', password: 'Password123!' }),
    })).json()) as { data: { token: string } };
    const basic = `Basic ${Buffer.from(`sub1:${created.data.token}`).toString('base64')}`;

    await mcp(adminCookie, 'create_post', { title: 'Secret unreleased draft', status: 'draft' });

    const rpcAs = async (headers: Record<string, string>, method: string, params: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return { status: res.status, text: await res.text() };
    };

    for (const name of ['site_summary', 'seo_audit', 'unused_media', 'broken_internal_links', 'list_media']) {
      const sub = await rpcAs({ Authorization: basic }, 'tools/call', { name, arguments: {} });
      expect(sub.text).not.toContain('Secret unreleased draft');
      expect(sub.text, name).toMatch(/Forbidden/);
      const ed = await rpcAs({ Cookie: editorCookie }, 'tools/call', { name, arguments: {} });
      expect(ed.status, name).toBe(200);
      expect(ed.text, name).not.toMatch(/Forbidden/);
    }
    const subCtx = await rpcAs({ Authorization: basic }, 'resources/read', { uri: 'mayo://context' });
    expect(subCtx.text).toMatch(/Forbidden/);
    const edCtx = await rpcAs({ Cookie: editorCookie }, 'resources/read', { uri: 'mayo://context' });
    expect(edCtx.text).toContain('Roles Test');
  });
});
