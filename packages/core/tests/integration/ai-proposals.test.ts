import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';

interface Proposal {
  id: string;
  tool: string;
  status: string;
  target: string;
  authorName: string;
  note: string | null;
  backup: string | null;
  result: { id?: string; slug?: string } | null;
  diff: { before: Record<string, unknown> | null; after: Record<string, unknown> | null; changes: Array<{ field: string; before: unknown; after: unknown }> };
}

/** AI3 proposals inbox and AI4 policy, audit log and undo. Runs on SQLite, PostgreSQL and MySQL. */
describe('AI proposals, policy, audit log and undo', () => {
  let server: Server;
  let baseUrl: string;
  let dir: string;
  const auth: Record<string, Record<string, string>> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth[who] ?? {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    return { status: res.status, json: json as { success?: boolean; data?: unknown; error?: { code: string; message: string }; result?: { isError?: boolean; content: Array<{ text: string }> } } };
  };
  const mcp = async (who: string, name: string, args: Record<string, unknown>) => {
    const res = await send(who, 'POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const r = res.json.result;
    const text = r?.content[0]?.text ?? JSON.stringify(res.json);
    return { isError: r?.isError === true || !r, text, data: (r && !r.isError ? JSON.parse(text) : null) as Record<string, unknown> | null };
  };
  const proposalOf = (data: unknown) => (data as { proposal: Proposal }).proposal;
  const getProposal = async (id: string) => (await send('admin', 'GET', `/api/v1/ai/proposals/${id}`)).json.data as Proposal;
  const post = async (id: string) =>
    ((await send('admin', 'GET', `/api/v1/content/post?status=all&limit=100`)).json.data as { items: Array<{ id: string; title: string; status: string }> }).items.find((p) => p.id === id);
  const login = async (who: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: who, password: 'Password123!' }),
    });
    auth[who] = { Cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };
  const addUser = async (username: string, roleId: string) => {
    await send('admin', 'POST', '/api/v1/users', { username, email: `${username}@example.com`, displayName: username, password: 'Password123!', roleId });
    await login(username);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-ai-proposals-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetLoginRateLimits();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Proposals Site', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' });
    await login('admin');
    await addUser('editor1', 'editor');
    await addUser('contrib1', 'contributor');
    // A role that may review proposals but not change the schema.
    await send('admin', 'POST', '/api/v1/users/roles', { id: 'reviewer', name: 'Reviewer', permissions: ['settings:manage', 'posts:read'] });
    await addUser('reviewer1', 'reviewer');
    // An application password flagged as AI by its name.
    const token = ((await send('editor1', 'POST', '/api/v1/auth/app-passwords', { name: 'AI: assistant' })).json.data as { token: string }).token;
    auth.editorAi = { Authorization: `Basic ${Buffer.from(`editor1:${token}`).toString('base64')}` };
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  let draftProposal: Proposal;

  it('AI write tools create a proposal (MCP, X-Mayo-AI, AI app password) and change nothing', async () => {
    const viaMcp = await mcp('editor1', 'create_post', { title: 'AI draft', contentText: 'Body', status: 'draft' });
    expect(viaMcp.isError).toBe(false);
    draftProposal = proposalOf(viaMcp.data);
    expect(draftProposal).toMatchObject({ status: 'pending', tool: 'create_post', target: 'post:new' });
    expect(draftProposal.diff.before).toBeNull();
    expect(draftProposal.diff.changes).toEqual(expect.arrayContaining([{ field: 'title', before: null, after: 'AI draft' }]));
    expect((viaMcp.data as { message: string }).message).toMatch(/Nothing was changed/);

    const viaHeader = await send('admin', 'POST', '/api/v1/ai/tools/update_site_settings', { siteTagline: 'AI tagline' }, { 'X-Mayo-AI': '1' });
    expect(proposalOf(viaHeader.json.data)).toMatchObject({ status: 'pending', target: 'settings', diff: { changes: [{ field: 'siteTagline', after: 'AI tagline' }] } });
    const viaAppPassword = await send('editorAi', 'POST', '/api/v1/ai/tools/create_post', { title: 'From AI password' });
    expect(proposalOf(viaAppPassword.json.data).status).toBe('pending');

    // Nothing was written.
    const posts = (await send('admin', 'GET', '/api/v1/content/post?status=all&limit=100')).json.data as { items: Array<{ title: string }> };
    expect(posts.items.map((p) => p.title)).not.toContain('AI draft');
    expect(((await send('admin', 'GET', '/api/v1/settings')).json.data as { siteTagline: string }).siteTagline).not.toBe('AI tagline');

    // The AI password cannot write around the tools; a normal human call still writes directly.
    expect((await send('editorAi', 'POST', '/api/v1/content/post', { title: 'Sneaky', contentBlocks: [] })).json.error?.code).toBe('AI_WRITE_REFUSED');
    expect((await send('editorAi', 'GET', '/api/v1/ai/proposals')).status).toBe(200);
    const human = await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'Human post' });
    expect((human.json.data as { id: string }).id).toBeTruthy();
  });

  it('the caller\'s permissions are checked before a proposal is stored', async () => {
    const publish = await mcp('contrib1', 'create_post', { title: 'Publish me', status: 'published' });
    expect(publish.isError).toBe(true);
    expect(publish.text).toMatch(/cannot publish/);
    const schema = await mcp('editor1', 'create_model', { slug: 'books', label: 'Books', publicRead: false, fields: [] });
    expect(schema.isError).toBe(true);
    expect(schema.text).toMatch(/schema:manage/);
  });

  it('lists proposals for admins (all) and authors (own only)', async () => {
    const all = (await send('admin', 'GET', '/api/v1/ai/proposals?status=pending')).json.data as { items: Proposal[]; total: number };
    expect(all.total).toBe(3);
    const own = (await send('editor1', 'GET', '/api/v1/ai/proposals')).json.data as { items: Proposal[] };
    expect(own.items.every((p) => p.authorName === 'editor1')).toBe(true);
    expect(own.items).toHaveLength(2);
    expect((await send('contrib1', 'GET', `/api/v1/ai/proposals/${draftProposal.id}`)).status).toBe(404);
    expect((await send('editor1', 'POST', `/api/v1/ai/proposals/${draftProposal.id}/approve`, {})).status).toBe(403);
  });

  it('approve applies the change once; reject keeps a note', async () => {
    const ok = await send('admin', 'POST', `/api/v1/ai/proposals/${draftProposal.id}/approve`, { note: 'Looks good' });
    expect(ok.status).toBe(200);
    const applied = ok.json.data as Proposal;
    expect(applied).toMatchObject({ status: 'applied', note: 'Looks good', backup: null });
    expect(applied.target).toBe(`post:${applied.result!.id}`);
    expect((await post(applied.result!.id!))).toMatchObject({ title: 'AI draft', status: 'draft' });
    expect((await send('admin', 'POST', `/api/v1/ai/proposals/${draftProposal.id}/approve`, {})).json.error?.code).toBe('NOT_PENDING');

    const pending = (await send('admin', 'GET', '/api/v1/ai/proposals?status=pending')).json.data as { items: Proposal[] };
    const settings = pending.items.find((p) => p.tool === 'update_site_settings')!;
    const rejected = (await send('admin', 'POST', `/api/v1/ai/proposals/${settings.id}/reject`, { note: 'Not now' })).json.data as Proposal;
    expect(rejected).toMatchObject({ status: 'rejected', note: 'Not now' });
    expect(((await send('admin', 'GET', '/api/v1/settings')).json.data as { siteTagline: string }).siteTagline).not.toBe('AI tagline');
  });

  it('a proposal whose target changed meanwhile is marked stale and not applied', async () => {
    const created = (await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'Original' })).json.data as { id: string };
    const p = proposalOf((await mcp('editor1', 'update_post', { id: created.id, title: 'AI title' })).data);
    expect(p.diff.changes).toEqual([{ field: 'title', before: 'Original', after: 'AI title' }]);
    await send('admin', 'POST', '/api/v1/ai/tools/update_post', { id: created.id, title: 'Human edit' });
    const res = await send('admin', 'POST', `/api/v1/ai/proposals/${p.id}/approve`, {});
    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe('STALE');
    expect((await getProposal(p.id)).status).toBe('stale');
    expect((await post(created.id))?.title).toBe('Human edit');
  });

  it('approve re-checks the approver\'s permissions; schema changes take a backup first', async () => {
    const p = proposalOf((await mcp('admin', 'create_model', { slug: 'books', label: 'Books', publicRead: false, fields: [{ name: 'title', label: 'Title', type: 'text' }] })).data);
    expect(p.diff.after).toMatchObject({ slug: 'books' });

    const refused = await send('reviewer1', 'POST', `/api/v1/ai/proposals/${p.id}/approve`, {});
    expect(refused.status).toBe(403);
    expect(refused.json.error?.message).toMatch(/schema:manage/);
    expect((await getProposal(p.id)).status).toBe('pending');

    const ok = (await send('admin', 'POST', `/api/v1/ai/proposals/${p.id}/approve`, {})).json.data as Proposal;
    expect(ok.status).toBe('applied');
    expect(ok.backup).toMatch(/^mayo-ai-proposal-/);
    expect(existsSync(join(dir, 'data', 'backups', ok.backup!))).toBe(true);
    expect((await send('admin', 'GET', '/api/v1/schema/models/books')).status).toBe(200);
  });

  it('the CLI with --ai makes a proposal too', async () => {
    const out = JSON.parse(await runCli(['ai:tool', 'create_post', '--json', '{"title":"CLI AI"}', '--ai'], { baseDir: dir })) as { proposal: Proposal };
    expect(out.proposal.status).toBe('pending');
  });
});
