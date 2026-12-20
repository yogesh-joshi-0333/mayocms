import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { runCli } from '../../src/server/cli.js';
import { createAuthenticator, registrationPayload } from './webauthn-helpers.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function makeZipBuffer(files: Record<string, string>): Buffer {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) {
    zip.addFile(name, Buffer.from(content, 'utf8'));
  }
  return zip.toBuffer();
}

describe('Phase 10: Plugin/Theme Security Sandbox + EmDash Features (MCP, FTS5, Passkeys, Typegen)', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-sec-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Security Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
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

  it('blocks malicious plugin ZIP attempting fs/unlinkSync/child_process and cleans up', async () => {
    const evilZip = makeZipBuffer({
      'evil-plugin/plugin.json': JSON.stringify({
        slug: 'evil-plugin',
        name: 'Evil Plugin',
        version: '1.0.0',
        entry: 'index.cjs',
      }),
      'evil-plugin/index.cjs': `const fs = require('node:fs'); fs.unlinkSync('/etc/passwd');`,
    });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(evilZip)], { type: 'application/zip' }), 'evil.zip');

    const res = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error?: { code: string } };
    expect(json.error?.code).toBe('SECURITY_VIOLATION');
    expect(existsSync(join(tempBaseDir, 'plugins', 'evil-plugin'))).toBe(false);
  });

  it('blocks malicious theme ZIP containing writeFileSync or eval', async () => {
    const evilThemeZip = makeZipBuffer({
      'evil-theme/theme.json': JSON.stringify({
        slug: 'evil-theme',
        name: 'Evil Theme',
        version: '1.0.0',
        type: 'template',
      }),
      'evil-theme/layouts/ThemeLayout.astro': `---\nconst x = eval('1+1');\n---\n<html></html>`,
    });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(evilThemeZip)], { type: 'application/zip' }), 'evil-theme.zip');

    const res = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error?: { code: string } };
    expect(json.error?.code).toBe('SECURITY_VIOLATION');
    expect(existsSync(join(tempBaseDir, 'themes', 'evil-theme'))).toBe(false);
  });

  it('allows safe plugin ZIP and runs it inside the VM sandbox', async () => {
    const safeZip = makeZipBuffer({
      'safe-banner/plugin.json': JSON.stringify({
        slug: 'safe-banner',
        name: 'Safe Banner',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['hooks:wp_head'],
      }),
      'safe-banner/index.cjs': `module.exports = { register(ctx) { ctx.filters.on('wp_head', (h) => h + '<!-- safe-banner -->'); } };`,
    });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(safeZip)], { type: 'application/zip' }), 'safe.zip');

    const uploadRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });
    expect(uploadRes.status).toBe(201);

    const toggleRes = await fetch(`${baseUrl}/api/v1/plugins/safe-banner/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ grantedPermissions: ['hooks:wp_head'] }),
    });
    expect(toggleRes.status).toBe(200);

    const listRes = await fetch(`${baseUrl}/api/v1/plugins`, {
      headers: { Cookie: adminCookie },
    });
    const listJson = (await listRes.json()) as {
      data: { items: Array<{ slug: string; sandboxed: boolean; security: { status: string } }> };
    };
    const found = listJson.data.items.find((p) => p.slug === 'safe-banner');
    expect(found?.sandboxed).toBe(true);
    expect(found?.security.status).toBe('safe');

    // Verify wp_head filter registered by the isolated worker actually runs!
    const { pluginEngine } = await import('../../src/server/services/plugins/plugin-engine.js');
    const headHtml = await pluginEngine.filters.apply('wp_head', '');
    expect(headHtml).toContain('<!-- safe-banner -->');

    // Reject .ts entrypoint on uploaded plugin
    const tsZip = makeZipBuffer({
      'ts-plugin/plugin.json': JSON.stringify({
        slug: 'ts-plugin',
        name: 'TS Plugin',
        version: '1.0.0',
        entry: 'index.ts',
      }),
      'ts-plugin/index.ts': `export function register() {}`,
    });
    const tsForm = new FormData();
    tsForm.append('file', new Blob([new Uint8Array(tsZip)], { type: 'application/zip' }), 'ts.zip');
    const tsRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: tsForm,
    });
    expect(tsRes.status).toBe(400);
  });

  it('exposes built-in MCP server (/api/v1/mcp) and SQLite FTS5 search (/api/v1/search)', async () => {
    // Create an application password for MCP auth
    const apRes = await fetch(`${baseUrl}/api/v1/auth/app-passwords`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Claude MCP', password: 'Password123!' }),
    });
    const apJson = (await apRes.json()) as { data: { token: string } };
    const basicAuth = `Basic ${Buffer.from(`admin:${apJson.data.token}`).toString('base64')}`;

    const listToolsRes = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: basicAuth },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(listToolsRes.status).toBe(200);
    const listToolsJson = (await listToolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(listToolsJson.result.tools.some((t) => t.name === 'create_post')).toBe(true);

    // AI writes become proposals by default; this site lets low-risk AI writes (drafts) run directly.
    await fetch(`${baseUrl}/api/v1/ai/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ site: 'direct' }),
    });

    // Create a draft via MCP, then publish it as a person (AI publishing waits for approval).
    const callRes = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: basicAuth },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'create_post',
          arguments: {
            title: 'Quantum Serverless Architecture',
            status: 'draft',
            contentText: 'FTS5 ranked search makes Mayo blazing fast.',
          },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const made = (await callRes.json()) as { result: { content: Array<{ text: string }> } };
    const { id: draftId } = JSON.parse(made.result.content[0]!.text) as { id: string };
    const published = await fetch(`${baseUrl}/api/v1/content/post/${draftId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: baseUrl },
      body: JSON.stringify({ status: 'published' }),
    });
    expect(published.status).toBe(200);

    // Query FTS5 search API
    const searchRes = await fetch(`${baseUrl}/api/v1/search?q=Quantum`);
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      data: { items: Array<{ title: string; slug: string }> };
    };
    expect(searchJson.data.items.some((i) => i.title.includes('Quantum'))).toBe(true);
  });

  it('supports Passkey (WebAuthn) registration and cryptographic login', async () => {
    process.env.PASSKEY_ORIGINS = baseUrl;
    const authenticator = createAuthenticator('es256');
    const privateKey = authenticator.privateKey;
    const credentialId = authenticator.credentialId.toString('base64url');

    const regOptRes = await fetch(`${baseUrl}/api/v1/auth/passkeys/register/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ password: 'Password123!' }),
    });
    const regOpt = (await regOptRes.json()) as { data: { challenge: string } };

    const regVerifyRes = await fetch(`${baseUrl}/api/v1/auth/passkeys/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Test YubiKey',
        ...registrationPayload(authenticator, {
          challenge: regOpt.data.challenge,
          origin: new URL(baseUrl).origin,
          rpId: new URL(baseUrl).hostname,
        }),
      }),
    });
    expect(regVerifyRes.status).toBe(201);

    // Login via Passkey (real WebAuthn authenticatorData: rpIdHash | flags | signCount)
    const rpId = new URL(baseUrl).hostname;
    const authData = (opts: { rpId?: string; flags?: number; counter: number }) => {
      const buf = Buffer.alloc(37);
      createHash('sha256').update(opts.rpId ?? rpId).digest().copy(buf, 0);
      buf[32] = opts.flags ?? 0x05; // UP + UV
      buf.writeUInt32BE(opts.counter, 33);
      return buf;
    };
    const attemptLogin = async (opts: { origin?: string; rpId?: string; flags?: number; counter: number }) => {
      const optRes = await fetch(`${baseUrl}/api/v1/auth/passkeys/login/options`, { method: 'POST' });
      const opt = (await optRes.json()) as { data: { challenge: string; rpId: string } };
      expect(opt.data.rpId).toBe(rpId);
      const clientDataBuf = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge: opt.data.challenge, origin: opts.origin ?? baseUrl })
      );
      const authenticatorDataBuf = authData(opts);
      const clientDataHash = createHash('sha256').update(clientDataBuf).digest();
      const signature = sign('sha256', Buffer.concat([authenticatorDataBuf, clientDataHash]), privateKey);
      return fetch(`${baseUrl}/api/v1/auth/passkeys/login/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          credentialId,
          clientDataJSON: clientDataBuf.toString('base64url'),
          authenticatorData: authenticatorDataBuf.toString('base64url'),
          signature: signature.toString('base64url'),
        }),
      });
    };

    try {
      // Rejections: phishing origin, wrong relying party, no user presence
      const badOrigin = await attemptLogin({ origin: 'https://evil.example', counter: 1 });
      expect(badOrigin.status).toBe(401);
      expect(((await badOrigin.json()) as { error: { code: string } }).error.code).toBe('INVALID_ORIGIN');
      const badRp = await attemptLogin({ rpId: 'evil.example', counter: 1 });
      expect(((await badRp.json()) as { error: { code: string } }).error.code).toBe('INVALID_RP_ID');
      const noUp = await attemptLogin({ flags: 0x04, counter: 1 });
      expect(((await noUp.json()) as { error: { code: string } }).error.code).toBe('USER_NOT_PRESENT');
      const noUv = await attemptLogin({ flags: 0x01, counter: 1 });
      expect(noUv.status).toBe(401);
      expect(((await noUv.json()) as { error: { code: string } }).error.code).toBe('USER_NOT_VERIFIED');

      // Success
      const loginVerifyRes = await attemptLogin({ counter: 5 });
      expect(loginVerifyRes.status).toBe(200);
      const passkeyCookie = extractCookie(loginVerifyRes.headers.get('set-cookie'));
      expect(passkeyCookie).toContain('mayo_session=');

      // Replayed / cloned authenticator: counter must strictly increase
      const replay = await attemptLogin({ counter: 5 });
      expect(((await replay.json()) as { error: { code: string } }).error.code).toBe('PASSKEY_COUNTER');
      const next = await attemptLogin({ counter: 6 });
      expect(next.status).toBe(200);
    } finally {
      delete process.env.PASSKEY_ORIGINS;
    }
  });

  it('generates TypeScript definitions via CLI generate:types', async () => {
    const out = await runCli(['generate:types'], { baseDir: tempBaseDir, dbPath });
    expect(out).toContain('Generated TypeScript definitions');
    const dtsPath = join(tempBaseDir, 'src', 'types', 'mayo-content.d.ts');
    expect(existsSync(dtsPath)).toBe(true);
    const content = readFileSync(dtsPath, 'utf8');
    expect(content).toContain('export interface PostContent');
  });

  it('prevents authors from editing/deleting admin posts and prevents subscribers from reading drafts via MCP', async () => {
    // Admin creates a draft post
    const adminPostRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ title: 'Admin Secret Draft', slug: 'admin-secret-draft', status: 'draft' }),
    });
    expect(adminPostRes.status).toBe(201);
    const adminPostJson = (await adminPostRes.json()) as { data: { post: { id: string } } };
    const adminPostId = adminPostJson.data.post.id;

    // Create author and subscriber users
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'author1',
        email: 'author1@example.com',
        displayName: 'Author One',
        password: 'Password123!',
        roleId: 'author',
      }),
    });
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        username: 'sub1',
        email: 'sub1@example.com',
        displayName: 'Subscriber One',
        password: 'Password123!',
        roleId: 'subscriber',
      }),
    });

    const authorLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'author1', password: 'Password123!' }),
    });
    const authorCookie = extractCookie(authorLogin.headers.get('set-cookie'));

    // Author cannot PATCH or DELETE admin's post
    const patchRes = await fetch(`${baseUrl}/api/v1/content/post/${adminPostId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: authorCookie },
      body: JSON.stringify({ title: 'Hijacked!' }),
    });
    expect(patchRes.status).toBe(403);

    const delRes = await fetch(`${baseUrl}/api/v1/content/post/${adminPostId}`, {
      method: 'DELETE',
      headers: { Cookie: authorCookie },
    });
    expect(delRes.status).toBe(403);

    // Subscriber cannot list draft posts via MCP
    const subLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sub1', password: 'Password123!' }),
    });
    const subCookie = extractCookie(subLogin.headers.get('set-cookie'));

    const mcpDraftRes = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'list_posts', arguments: { status: 'draft' } },
      }),
    });
    const mcpDraftJson = (await mcpDraftRes.json()) as { result?: { isError?: boolean } };
    expect(mcpDraftJson.result?.isError).toBe(true);
  });
});
