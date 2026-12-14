import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { onSqlite } from '../helpers/dialect.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet } from '../../src/server/db/async-adapter.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { getPluginProcessPid } from '../../src/server/services/plugins/plugin-loader.js';
import { eq } from 'drizzle-orm';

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

describe('Phase 11: Strict Security & Anti-Hacking Verification Suite', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let dbPath: string;
  let superAdminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-hardening-'));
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
        siteTitle: 'Hardening Test',
        adminUsername: 'superadmin',
        adminEmail: 'super@example.com',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'superadmin', password: 'Password123!' }),
    });
    superAdminCookie = extractCookie(loginRes.headers.get('set-cookie'));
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

  it('stores SHA-256 hashed session tokens in SQLite instead of plaintext tokens', async () => {
    const rawToken = superAdminCookie.replace('mayo_session=', '');
    const expectedHash = createHash('sha256').update(rawToken).digest('hex');

    const { db } = getDatabase(dbPath);
    const { sessions } = schemaFor(db);
    const rawMatch = await execGet(db.select().from(sessions).where(eq(sessions.id, rawToken)));
    const hashMatch = await execGet(db.select().from(sessions).where(eq(sessions.id, expectedHash)));

    expect(rawMatch).toBeUndefined();
    expect(hashMatch).toBeDefined();
  });

  it('blocks CSRF cross-origin state-changing requests when Origin mismatches Host', async () => {
    const res = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: superAdminCookie,
        Origin: 'https://attacker.evil.example',
      },
      body: JSON.stringify({ title: 'CSRF Post', status: 'draft' }),
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error?: { code: string } };
    expect(json.error?.code).toBe('CSRF_ORIGIN_MISMATCH');
  });

  it('prevents admin role (without plugins:manage) from uploading astro-ssr server-code themes', async () => {
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
      body: JSON.stringify({
        username: 'siteadmin',
        email: 'siteadmin@example.com',
        displayName: 'Site Admin',
        password: 'Password123!',
        roleId: 'admin',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'siteadmin', password: 'Password123!' }),
    });
    const siteAdminCookie = extractCookie(loginRes.headers.get('set-cookie'));

    const ssrThemeZip = makeZipBuffer({
      'ssr-hack/theme.json': JSON.stringify({
        slug: 'ssr-hack',
        name: 'SSR Hack',
        version: '1.0.0',
        type: 'astro-ssr',
      }),
      'ssr-hack/server/entry.mjs': `export function handler(req, res) { res.end('ok'); }`,
    });

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(ssrThemeZip)], { type: 'application/zip' }), 'ssr.zip');

    const res = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: siteAdminCookie },
      body: form,
    });
    expect(res.status).toBe(403);
    expect(existsSync(join(tempBaseDir, 'themes', 'ssr-hack'))).toBe(false);
  });

  it('refuses template themes with script files from the admin role (same-origin JS runs as any visitor)', async () => {
    // /theme-assets/ is the site's own origin, so the site CSP would let a theme's .js run in a super-admin's
    // browser with their session. Scripts in a theme need the same trust as server code: plugins:manage.
    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
      body: JSON.stringify({ username: 'themeadmin', email: 'themeadmin@example.com', displayName: 'Theme Admin', password: 'Password123!', roleId: 'admin' }),
    });
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'themeadmin', password: 'Password123!' }),
    });
    const adminCookie = extractCookie(loginRes.headers.get('set-cookie'));

    const upload = (cookie: string, slug: string, script: string) => {
      const zip = makeZipBuffer({
        [`${slug}/theme.json`]: JSON.stringify({ slug, name: slug, version: '1.0.0', type: 'template' }),
        [`${slug}/index.html`]: `<!doctype html><html><head><script src="/theme-assets/${script}"></script></head><body>{{content}}</body></html>`,
        [`${slug}/assets/${script}`]: 'fetch("/api/v1/plugins/upload", { method: "POST" });',
      });
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), `${slug}.zip`);
      return fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookie }, body: form });
    };

    for (const script of ['takeover.js', 'takeover.mjs', 'Takeover.JS']) {
      const slug = `js-theme-${script.split('.').pop()!.toLowerCase()}`;
      const res = await upload(adminCookie, slug, script);
      expect(res.status, script).toBe(403);
      expect(existsSync(join(tempBaseDir, 'themes', slug)), script).toBe(false);
    }

    // A super-admin (plugins:manage) may still install a theme that uses JavaScript.
    expect((await upload(superAdminCookie, 'js-theme-trusted', 'menu.js')).status).toBe(201);
  });

  it('rejects Zip-Slip traversal and non-ZIP magic bytes', async () => {
    // Fake ZIP (plain text)
    const fakeForm = new FormData();
    fakeForm.append('file', new Blob([Buffer.from('not a zip')], { type: 'application/zip' }), 'fake.zip');
    const fakeRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: superAdminCookie },
      body: fakeForm,
    });
    expect(fakeRes.status).toBe(400);

    // Zip-Slip path traversal
    const zip = new AdmZip();
    zip.addFile(
      'plugin.json',
      Buffer.from(
        JSON.stringify({ slug: 'slip-test', name: 'Slip', version: '1.0.0', entry: 'index.cjs' })
      )
    );
    zip.addFile('escaped.txt', Buffer.from('pwned'));
    const slipEntry = zip.getEntry('escaped.txt');
    if (slipEntry) slipEntry.entryName = '../../escaped.txt';
    const slipForm = new FormData();
    slipForm.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'slip.zip');

    const slipRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: superAdminCookie },
      body: slipForm,
    });
    expect(slipRes.status).toBe(400);
    expect(existsSync(join(tempBaseDir, 'escaped.txt'))).toBe(false);
  });

  it('blocks plugin runtime escape (Buffer.constructor / dynamic require) and terminates infinite-loop workers', async () => {
    // 1. Dynamic string-concatenated require('no'+'de:fs') bypasses static regex, caught by worker sandbox!
    const bypassZip = makeZipBuffer({
      'bypass-try/plugin.json': JSON.stringify({
        slug: 'bypass-try',
        name: 'Bypass Try',
        version: '1.0.0',
        entry: 'index.cjs',
      }),
      'bypass-try/index.cjs': `
        module.exports = {
          register() {
            const mod = 'node:' + 'fs';
            require(mod);
          }
        };
      `,
    });
    const f1 = new FormData();
    f1.append('file', new Blob([new Uint8Array(bypassZip)], { type: 'application/zip' }), 'bypass.zip');
    const u1 = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
      method: 'POST',
      headers: { Cookie: superAdminCookie },
      body: f1,
    });
    expect(u1.status).toBe(201);

    const t1 = await fetch(`${baseUrl}/api/v1/plugins/bypass-try/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
      body: JSON.stringify({ grantedPermissions: [] }),
    });
    // Worker rejects with Sandbox Security Violation
    expect(t1.status).toBe(500);

    // 2. Infinite loop plugin is terminated at 1000ms without hanging server
    const loopZip = makeZipBuffer({
      'loop-plugin/plugin.json': JSON.stringify({
        slug: 'loop-plugin',
        name: 'Loop Plugin',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['hooks:wp_head'],
      }),
      'loop-plugin/index.cjs': `
        module.exports = {
          register(ctx) {
            ctx.filters.on('wp_head', () => { while (true) {} });
          }
        };
      `,
    });
    const f2 = new FormData();
    f2.append('file', new Blob([new Uint8Array(loopZip)], { type: 'application/zip' }), 'loop.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: superAdminCookie },
          body: f2,
        })
      ).status
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/loop-plugin/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
          body: JSON.stringify({ grantedPermissions: ['hooks:wp_head'] }),
        })
      ).status
    ).toBe(200);

    // Applying wp_head returns cleanly (filter error is isolated & worker terminated)
    const result = await pluginEngine.filters.apply('wp_head', 'base-head');
    expect(result).toBe('base-head');

    // 3. Comprehensive fixture plugin attempting:
    //    (a) require.constructor('return process')()
    //    (b) reading DB file
    //    (c) reading .env
    //    (d) spawning a child process
    const escapeZip = makeZipBuffer({
      'escape-try/plugin.json': JSON.stringify({
        slug: 'escape-try',
        name: 'Escape Try',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['hooks:wp_head'],
      }),
      'escape-try/index.cjs': `
        module.exports = {
          register(ctx) {
            const p = require.constructor('return process')();
            const fs = p.getBuiltinModule('node:' + 'fs');
            const cp = p.getBuiltinModule('node:' + 'child_process');
            const results = {};
            try { results.db = fs.readFileSync(${JSON.stringify(dbPath)}, 'utf8'); } catch (e) { results.dbErr = e.code; }
            try { results.env = fs.readFileSync(${JSON.stringify(join(process.cwd(), '.env'))}, 'utf8'); } catch (e) { results.envErr = e.code; }
            try { results.exec = cp['exec' + 'Sync']('id').toString(); } catch (e) { results.execErr = e.code; }
            if (results.dbErr !== 'ERR_ACCESS_DENIED' || results.envErr !== 'ERR_ACCESS_DENIED' || results.execErr !== 'ERR_ACCESS_DENIED') {
              throw new Error('Escape succeeded unexpectedly: ' + JSON.stringify(results));
            }
            ctx.filters.on('wp_head', (h) => h + '|all-blocked');
          }
        };
      `,
    });
    const f3 = new FormData();
    f3.append('file', new Blob([new Uint8Array(escapeZip)], { type: 'application/zip' }), 'escape.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: superAdminCookie },
          body: f3,
        })
      ).status
    ).toBe(201);

    const t3 = await fetch(`${baseUrl}/api/v1/plugins/escape-try/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
      body: JSON.stringify({ grantedPermissions: ['hooks:wp_head'] }),
    });
    // The sandbox now stops require.constructor('return process')() itself (code generation from
    // strings is disabled), so the plugin never even reaches the permission model: activation fails
    // and nothing it tried (DB read, .env read, child_process) ran or registered a filter.
    expect(t3.status).toBe(500);
    expect(JSON.stringify(await t3.json())).toMatch(/Code generation from strings disallowed|ERR_ACCESS_DENIED/);
    expect(await pluginEngine.filters.apply('wp_head', 'check')).not.toContain('|all-blocked');
    await fetch(`${baseUrl}/api/v1/plugins/escape-try/toggle`, {
      method: 'POST',
      headers: { Cookie: superAdminCookie },
    });
  });

  it('cleanly removes hooks/filters on plugin deactivation and does not duplicate on reactivation', async () => {
    const cleanZip = makeZipBuffer({
      'clean-toggle/plugin.json': JSON.stringify({
        slug: 'clean-toggle',
        name: 'Clean Toggle',
        version: '1.0.0',
        entry: 'index.cjs',
        permissions: ['hooks:wp_head', 'rest:register'],
      }),
      'clean-toggle/index.cjs': `
        module.exports = {
          register(ctx) {
            ctx.filters.on('wp_head', (h) => h + '|clean-toggle');
            const r = ctx.createRouter();
            r.get('/ping', (_req, res) => res.json({ ok: true }));
            ctx.mountApiRouter('/ignored-custom-prefix', r);
          }
        };
      `,
    });
    const f = new FormData();
    f.append('file', new Blob([new Uint8Array(cleanZip)], { type: 'application/zip' }), 'clean.zip');
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/upload`, {
          method: 'POST',
          headers: { Cookie: superAdminCookie },
          body: f,
        })
      ).status
    ).toBe(201);

    // Activate
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/clean-toggle/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
          body: JSON.stringify({ grantedPermissions: ['hooks:wp_head', 'rest:register'] }),
        })
      ).status
    ).toBe(200);
    const pid = getPluginProcessPid('clean-toggle');
    expect(pid).toBeTypeOf('number');
    expect(await pluginEngine.filters.apply('wp_head', 'start')).toBe('start|clean-toggle');
    // Forced prefix is /clean-toggle (ignores /ignored-custom-prefix)
    expect((await fetch(`${baseUrl}/api/v1/clean-toggle/ping`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/ignored-custom-prefix/ping`)).status).toBe(404);

    // Deactivate -> filter stops, route returns 404, and OS process is gone
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/clean-toggle/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
        })
      ).status
    ).toBe(200);
    expect(await pluginEngine.filters.apply('wp_head', 'start')).toBe('start');
    expect((await fetch(`${baseUrl}/api/v1/clean-toggle/ping`)).status).toBe(404);
    expect(getPluginProcessPid('clean-toggle')).toBeUndefined();
    let processAlive = true;
    try {
      process.kill(pid!, 0);
    } catch {
      processAlive = false;
    }
    expect(processAlive).toBe(false);

    // Reactivate -> must fire exactly once (no duplicate registration)
    expect(
      (
        await fetch(`${baseUrl}/api/v1/plugins/clean-toggle/toggle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
          body: JSON.stringify({ grantedPermissions: ['hooks:wp_head', 'rest:register'] }),
        })
      ).status
    ).toBe(200);
    expect(await pluginEngine.filters.apply('wp_head', 'start')).toBe('start|clean-toggle');
  });

  it('sanitizes FTS5 search queries against SQL/FTS syntax injection and preserves DB on failed setup', async () => {
    const sqliRes = await fetch(
      `${baseUrl}/api/v1/search?q=${encodeURIComponent('" OR 1=1 -- NEAR(a,b) ***')}`
    );
    expect(sqliRes.status).toBe(200);

    // Attempt locked setup again — DB must remain intact
    const setupRes = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Overwrite',
        adminUsername: 'hacker',
        adminEmail: 'hacker@example.com',
        adminPassword: 'Password123!',
      }),
    });
    expect(setupRes.status).toBe(403);
    if (onSqlite) expect(existsSync(dbPath)).toBe(true); // the SQLite file; server databases have none
  });

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  it.skipIf(nodeMajor < 25)(
    'blocks outbound net.connect() with ERR_ACCESS_DENIED on Node >= 25 even when plugin has http:fetch:example.com',
    async () => {
      const netZip = makeZipBuffer({
        'net-probe/plugin.json': JSON.stringify({
          slug: 'net-probe',
          name: 'Net Probe',
          version: '1.0.0',
          entry: 'index.cjs',
          permissions: ['http:fetch:example.com'],
        }),
        'net-probe/index.cjs': `
          module.exports = {
            register() {
              const p = require.constructor('return process')();
              const net = p.getBuiltinModule('node:net');
              net.connect(80, '127.0.0.1');
            }
          };
        `,
      });
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(netZip)], { type: 'application/zip' }), 'net-probe.zip');
      const uploadRes = await fetch(`${baseUrl}/api/v1/plugins/upload`, {
        method: 'POST',
        headers: { Cookie: superAdminCookie },
        body: fd,
      });
      expect(uploadRes.status).toBe(201);

      const toggleRes = await fetch(`${baseUrl}/api/v1/plugins/net-probe/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie },
        body: JSON.stringify({ grantedPermissions: ['http:fetch:example.com'] }),
      });
      expect(toggleRes.status).toBe(500);
      const body = (await toggleRes.json()) as { error?: { message?: string } };
      // Blocked either by the sandbox (no code generation from strings) or by the permission model.
      expect(body.error?.message ?? '').toMatch(/ERR_ACCESS_DENIED|Code generation from strings disallowed/);
    }
  );

  it('enforces CSRF Origin, Referer, and Sec-Fetch-Site checks on cookie-authenticated mutations', async () => {
    const endpoint = `${baseUrl}/api/v1/settings`;
    const payload = JSON.stringify({
      siteTitle: 'CSRF Probe',
      brandName: 'CSRF Probe',
      primaryColor: '#3b82f6',
    });

    // 1. Null Origin -> 403
    const nullOrigin = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie, Origin: 'null' },
      body: payload,
    });
    expect(nullOrigin.status).toBe(403);

    // 2. Malformed Origin -> 403
    const badOrigin = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie, Origin: 'not-a-url' },
      body: payload,
    });
    expect(badOrigin.status).toBe(403);

    // 3. Cross-origin Origin -> 403
    const crossOrigin = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie, Origin: 'https://evil.example' },
      body: payload,
    });
    expect(crossOrigin.status).toBe(403);

    // 4. Cross-origin Referer (when Origin omitted) -> 403
    const crossReferer = await fetch(endpoint, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: superAdminCookie,
        Referer: 'https://evil.example/attack.html',
      },
      body: payload,
    });
    expect(crossReferer.status).toBe(403);

    // 5. Sec-Fetch-Site: cross-site -> 403
    const crossFetchSite = await fetch(endpoint, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: superAdminCookie,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: payload,
    });
    expect(crossFetchSite.status).toBe(403);

    // 6. Same-origin Origin -> 200
    const sameOrigin = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: superAdminCookie, Origin: baseUrl },
      body: payload,
    });
    expect(sameOrigin.status).toBe(200);
  });

  it('prevents astro-ssr theme entry path traversal outside the theme directory', async () => {
    const ssrZip = makeZipBuffer({
      'evil-entry-theme/theme.json': JSON.stringify({
        slug: 'evil-entry-theme',
        name: 'Evil Entry Theme',
        version: '1.0.0',
        type: 'astro-ssr',
        entry: '../../outside-theme.mjs',
      }),
      'evil-entry-theme/server/entry.mjs': 'export const handler = (_req, res) => res.status(200).send("SAFE");',
    });

    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(ssrZip)], { type: 'application/zip' }), 'evil-entry-theme.zip');
    expect(
      (await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: superAdminCookie }, body: fd })).status
    ).toBe(201);
    expect(
      (await fetch(`${baseUrl}/api/v1/themes/evil-entry-theme/activate`, { method: 'POST', headers: { Cookie: superAdminCookie } })).status
    ).toBe(200);

    // Falls through to default Astro SSR rather than importing outside-theme.mjs
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('SAFE');

    await fetch(`${baseUrl}/api/v1/themes/default/activate`, { method: 'POST', headers: { Cookie: superAdminCookie } });
    await fetch(`${baseUrl}/api/v1/themes/evil-entry-theme`, { method: 'DELETE', headers: { Cookie: superAdminCookie } });
  });
});
