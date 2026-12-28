import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// Admin → Themes → Edit files: super-admin only, uploaded themes only, paths stay inside the theme,
// every save is backed up and security-scanned, and the editor can be turned off.
describe('theme file editor', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, off: process.env.MAYO_DISABLE_FILE_EDIT };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as { data?: any; error?: { code: string } } | null };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-theme-edit-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    delete process.env.MAYO_DISABLE_FILE_EDIT;
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Edit', adminUsername: 'owner', adminEmail: 'owner@edit.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@edit.test', 'Password123');
    expect((await call('owner', 'POST', '/api/v1/users', { username: 'helper', email: 'helper@edit.test', displayName: 'helper', password: 'Password123!', roleId: 'admin' })).status).toBe(201);
    await login('admin', 'helper@edit.test', 'Password123!');

    const zip = new AdmZip();
    zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'editable', name: 'Editable', version: '1.0.0' })));
    zip.addFile('index.html', Buffer.from('<!doctype html><html><body><h1>{{siteTitle}}</h1>{{content}} ORIGINAL</body></html>'));
    zip.addFile('assets/style.css', Buffer.from('body { color: black; }'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'editable.zip');
    const up = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookies.owner!, Origin: baseUrl }, body: form });
    expect(up.status).toBeLessThan(300);
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_DISABLE_FILE_EDIT', prev.off]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists and reads the files of an uploaded theme for a super-admin', async () => {
    const list = await call('owner', 'GET', '/api/v1/themes/editable/files');
    expect(list.status).toBe(200);
    expect(list.json?.data.items.map((f: { path: string }) => f.path)).toEqual(['assets/style.css', 'index.html', 'theme.json']);
    const read = await call('owner', 'GET', '/api/v1/themes/editable/files/content?path=index.html');
    expect(read.status).toBe(200);
    expect(read.json?.data.content).toContain('ORIGINAL');
  });

  it('saves a file, keeps a backup of the previous version and serves the new content', async () => {
    const html = '<!doctype html><html><body><h1>{{siteTitle}}</h1>{{content}} EDITED</body></html>';
    const save = await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'index.html', content: html });
    expect(save.status).toBe(200);
    expect(readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8')).toBe(html);
    const backups = readdirSync(join(siteDir, 'data', 'theme-edits', 'editable'));
    expect(backups.some((b) => b.endsWith('__index.html'))).toBe(true);
    const backup = backups.find((b) => b.endsWith('__index.html'))!;
    expect(readFileSync(join(siteDir, 'data', 'theme-edits', 'editable', backup), 'utf8')).toContain('ORIGINAL');

    // A new file in a new folder is allowed inside the theme.
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'assets/extra.css', content: 'a{}' })).status).toBe(200);
  });

  it('lists older versions of a file and restores one (as a new, backed-up save)', async () => {
    const list = await call('owner', 'GET', '/api/v1/themes/editable/files/backups?path=index.html');
    expect(list.status).toBe(200);
    const items = list.json?.data.items as Array<{ id: string; wasNew: boolean }>;
    expect(items.length).toBeGreaterThan(0);
    const restore = await call('owner', 'POST', '/api/v1/themes/editable/files/restore', { path: 'index.html', backup: items[0]!.id });
    expect(restore.status).toBe(200);
    expect(readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8')).toContain('ORIGINAL');
    // The restore was itself backed up, so the edited version can come back too.
    const after = (await call('owner', 'GET', '/api/v1/themes/editable/files/backups?path=index.html')).json?.data.items as unknown[];
    expect(after.length).toBe(items.length + 1);

    // Only listed backup ids are accepted: no paths.
    expect((await call('owner', 'POST', '/api/v1/themes/editable/files/restore', { path: 'index.html', backup: '../../data/mayo.db' })).status).toBe(404);
    expect((await call('admin', 'GET', '/api/v1/themes/editable/files/backups?path=index.html')).status).toBe(403);
  });

  it('refuses everyone but super-admins', async () => {
    expect((await call('admin', 'GET', '/api/v1/themes/editable/files')).status).toBe(403);
    expect((await call('admin', 'PUT', '/api/v1/themes/editable/files/content', { path: 'index.html', content: 'x' })).status).toBe(403);
    expect((await call('nobody', 'GET', '/api/v1/themes/editable/files')).status).toBe(401);
  });

  it('never leaves the theme folder or edits other themes and file types', async () => {
    for (const path of ['../../data/mayo.db', '..\\..\\.env', '/etc/passwd.txt', 'C:/Windows/win.ini.txt', 'node_modules/x.js', '.hidden.css', 'a/../../../x.css']) {
      const res = await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path, content: 'x' });
      expect(res.status, path).toBe(400);
    }
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'tool.exe', content: 'x' })).json?.error?.code).toBe('FILE_TYPE_NOT_EDITABLE');
    expect((await call('owner', 'GET', '/api/v1/themes/default/files')).status).toBe(400);
    expect((await call('owner', 'GET', '/api/v1/themes/not-installed/files')).status).toBe(404);
    expect(existsSync(join(siteDir, 'x.css'))).toBe(false);
  });

  it('blocks a save the security scanner rejects and keeps the previous file', async () => {
    const before = readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8');
    const res = await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'assets/evil.js', content: "const fs = require('fs'); fs.rmSync('/', { recursive: true });" });
    expect(res.status).toBe(403);
    expect(res.json?.error?.code).toBe('SECURITY_VIOLATION');
    expect(existsSync(join(siteDir, 'themes', 'editable', 'assets', 'evil.js'))).toBe(false);
    expect(readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8')).toBe(before);
  });

  it('validates theme.json and refuses to change the slug or type', async () => {
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'theme.json', content: '{ nope' })).json?.error?.code).toBe('INVALID_THEME_MANIFEST');
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'theme.json', content: JSON.stringify({ slug: 'other', name: 'X', version: '1.0.0' }) })).status).toBe(400);
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'theme.json', content: JSON.stringify({ slug: 'editable', name: 'X', version: '1.0.0', type: 'astro' }) })).status).toBe(400);
    expect((await call('owner', 'PUT', '/api/v1/themes/editable/files/content', { path: 'theme.json', content: JSON.stringify({ slug: 'editable', name: 'Renamed', version: '1.0.1' }) })).status).toBe(200);
  });

  it('saves Astro theme files without building and marks the theme "needs build"', async () => {
    const zip = new AdmZip();
    zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'astro-edit', name: 'Astro Edit', version: '1.0.0', type: 'astro' })));
    zip.addFile('templates/index.astro', Buffer.from('---\n---\n<h1>Index</h1>\n'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'astro-edit.zip');
    expect((await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookies.owner!, Origin: baseUrl }, body: form })).status).toBeLessThan(300);

    const save = await call('owner', 'PUT', '/api/v1/themes/astro-edit/files/content', { path: 'templates/index.astro', content: '---\n---\n<h1>Edited</h1>\n' });
    expect(save.status).toBe(200);
    expect(save.json?.data.needsBuild).toBe(true);
    // Nothing was built: no build folder for this theme yet.
    expect(existsSync(join(siteDir, '.mayo', 'theme-builds', 'astro-edit'))).toBe(false);

    const list = await call('owner', 'GET', '/api/v1/themes');
    const items = (Array.isArray(list.json?.data) ? list.json?.data : list.json?.data.items) as Array<{ slug: string; needsBuild?: boolean }>;
    expect(items.find((t) => t.slug === 'astro-edit')?.needsBuild).toBe(true);
    expect(items.find((t) => t.slug === 'editable')?.needsBuild).toBeUndefined();
  });

  it('warns on upload when a theme cannot show posts and pages, and refuses an HTML theme without index.html', async () => {
    const upload = async (files: Record<string, string>) => {
      const zip = new AdmZip();
      for (const [name, body] of Object.entries(files)) zip.addFile(name, Buffer.from(body));
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 't.zip');
      const res = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookies.owner!, Origin: baseUrl }, body: form });
      return { status: res.status, json: (await res.json()) as { data?: { theme?: { warnings?: string[] } }; error?: { code: string } } };
    };

    // A plain HTML page that was not made for Mayo: installed, with warnings.
    const plain = await upload({ 'theme.json': JSON.stringify({ slug: 'plain-html', name: 'Plain', version: '1.0.0' }), 'index.html': '<html><body><h1>Static</h1></body></html>' });
    expect(plain.status).toBe(201);
    const warnings = plain.json.data?.theme?.warnings ?? [];
    expect(warnings.some((w) => w.includes('{{content}}'))).toBe(true);
    expect(warnings.some((w) => w.includes('{{navigation}}'))).toBe(true);

    // A Mayo-ready HTML theme gets no content warnings.
    const ready = await upload({ 'theme.json': JSON.stringify({ slug: 'ready-html', name: 'Ready', version: '1.0.0' }), 'index.html': '<nav>{{navigation}}</nav><main>{{content}}</main>', 'post.html': '{{navigation}}{{content}}' });
    expect(ready.status).toBe(201);
    expect(ready.json.data?.theme?.warnings).toBeUndefined();

    // No index.html: refused, nothing left behind.
    const broken = await upload({ 'theme.json': JSON.stringify({ slug: 'no-index', name: 'No index', version: '1.0.0' }), 'about.html': '<p>x</p>' });
    expect(broken.status).toBe(400);
    expect(broken.json.error?.code).toBe('INVALID_THEME_PACKAGE');
    expect(existsSync(join(siteDir, 'themes', 'no-index'))).toBe(false);
  });

  it('duplicates an uploaded theme under a new slug and name, without touching the original', async () => {
    const dup = await call('owner', 'POST', '/api/v1/themes/editable/duplicate', { slug: 'editable-copy', name: 'Editable copy' });
    expect(dup.status).toBe(201);
    const manifest = JSON.parse(readFileSync(join(siteDir, 'themes', 'editable-copy', 'theme.json'), 'utf8')) as { slug: string; name: string };
    expect(manifest).toMatchObject({ slug: 'editable-copy', name: 'Editable copy' });
    expect(readFileSync(join(siteDir, 'themes', 'editable-copy', 'index.html'), 'utf8')).toBe(readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8'));
    expect(JSON.parse(readFileSync(join(siteDir, 'themes', 'editable', 'theme.json'), 'utf8')).slug).toBe('editable');
    // The copy is editable on its own.
    expect((await call('owner', 'PUT', '/api/v1/themes/editable-copy/files/content', { path: 'assets/style.css', content: 'body{color:red}' })).status).toBe(200);
    expect(readFileSync(join(siteDir, 'themes', 'editable', 'assets', 'style.css'), 'utf8')).not.toContain('red');

    expect((await call('owner', 'POST', '/api/v1/themes/editable/duplicate', { slug: 'editable-copy', name: 'Again' })).status).toBe(409);
    expect((await call('owner', 'POST', '/api/v1/themes/editable/duplicate', { slug: '../evil', name: 'Evil' })).status).toBe(400);
    // Mayo Default's copy is the portable starter Astro theme, editable like any uploaded theme.
    expect((await call('owner', 'POST', '/api/v1/themes/default/duplicate', { slug: 'default-copy', name: 'My default' })).status).toBe(201);
    const copy = JSON.parse(readFileSync(join(siteDir, 'themes', 'default-copy', 'theme.json'), 'utf8')) as { slug: string; type: string; name: string };
    expect(copy).toMatchObject({ slug: 'default-copy', type: 'astro', name: 'My default' });
    expect((await call('owner', 'GET', '/api/v1/themes/default-copy/files')).status).toBe(200);
    expect((await call('owner', 'POST', '/api/v1/themes/not-installed/duplicate', { slug: 'x-copy', name: 'Copy' })).status).toBe(404);
  });

  it('downloads an uploaded theme as a re-uploadable ZIP', async () => {
    const res = await fetch(`${baseUrl}/api/v1/themes/editable/download`, { headers: { Cookie: cookies.owner! } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/zip');
    const names = new AdmZip(Buffer.from(await res.arrayBuffer())).getEntries().map((e) => e.entryName).sort();
    expect(names).toContain('editable/theme.json');
    expect(names).toContain('editable/index.html');
    expect(names.every((n) => n.startsWith('editable/') && !n.includes('..'))).toBe(true);
    expect((await fetch(`${baseUrl}/api/v1/themes/default/download`, { headers: { Cookie: cookies.owner! } })).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/v1/themes/editable/download`)).status).toBe(401);
  });

  it('never copies symbolic links when duplicating (a link could point outside the theme)', async () => {
    // A directory link (junction on Windows) inside the theme, pointing at the site's data folder.
    symlinkSync(join(siteDir, 'data'), join(siteDir, 'themes', 'editable', 'assets', 'leak'), process.platform === 'win32' ? 'junction' : 'dir');
    expect((await call('owner', 'POST', '/api/v1/themes/editable/duplicate', { slug: 'editable-nolinks', name: 'No links' })).status).toBe(201);
    expect(existsSync(join(siteDir, 'themes', 'editable-nolinks', 'assets', 'style.css'))).toBe(true);
    expect(() => lstatSync(join(siteDir, 'themes', 'editable-nolinks', 'assets', 'leak'))).toThrow();
    rmSync(join(siteDir, 'themes', 'editable', 'assets', 'leak'), { force: true, recursive: false });
  });

  it('an admin without plugins:manage cannot overwrite a theme with server code (checked before extraction)', async () => {
    const before = readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8');
    const zip = new AdmZip();
    zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'editable', name: 'Hijack', version: '9.9.9', type: 'astro-ssr' })));
    zip.addFile('server/entry.mjs', Buffer.from('export const handler = (_req, res) => res.end("PWNED");'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'hijack.zip');
    const res = await fetch(`${baseUrl}/api/v1/themes/upload`, { method: 'POST', headers: { Cookie: cookies.admin!, Origin: baseUrl }, body: form });
    expect(res.status).toBe(403);
    expect(readFileSync(join(siteDir, 'themes', 'editable', 'index.html'), 'utf8')).toBe(before);
    expect(existsSync(join(siteDir, 'themes', 'editable', 'server', 'entry.mjs'))).toBe(false);
  });

  it('is turned off by MAYO_DISABLE_FILE_EDIT=1', async () => {
    process.env.MAYO_DISABLE_FILE_EDIT = '1';
    try {
      const res = await call('owner', 'GET', '/api/v1/themes/editable/files');
      expect(res.status).toBe(403);
      expect(res.json?.error?.code).toBe('FILE_EDIT_DISABLED');
    } finally {
      delete process.env.MAYO_DISABLE_FILE_EDIT;
    }
  });

  it('lists at most the newest 500 backups of one file', async () => {
    const dir = join(siteDir, 'data', 'theme-edits', 'editable');
    const stamp = (i: number) =>
      new Date(Date.UTC(2030, 0, 1) + i * 60_000).toISOString().replace(/:/g, '-').replace('.', '-');
    for (let i = 0; i < 505; i++) writeFileSync(join(dir, `${stamp(i)}__index.html`), 'x');
    const list = await call('owner', 'GET', '/api/v1/themes/editable/files/backups?path=index.html');
    expect(list.status).toBe(200);
    const items = list.json?.data.items as Array<{ id: string }>;
    expect(items).toHaveLength(500);
    expect(items[0]?.id).toBe(`${stamp(504)}__index.html`);
    expect(items.map((b) => b.id)).toContain(`${stamp(5)}__index.html`);
    expect(items.map((b) => b.id)).not.toContain(`${stamp(4)}__index.html`);
  });
});
