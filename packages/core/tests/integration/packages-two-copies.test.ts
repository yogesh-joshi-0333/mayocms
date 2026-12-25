import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import AdmZip from 'adm-zip';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** Two copies of Mayo, each with its own disk, on one database: how Vercel and containers without a disk run it. */
const SERVER = resolve(import.meta.dirname, '../../dist/server/server.js');
const SETUP_TOKEN = 'setup-token-for-this-test';
const PASSWORD = 'Password123!';

let root: string;
let a: Copy;
let b: Copy;
let cookie = '';

interface Copy {
  url: string;
  stop: () => Promise<void>;
  log: () => string;
}

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

async function start(disk: string, extraEnv: Record<string, string> = {}): Promise<Copy> {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const keep = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  const child: ChildProcess = spawn(process.execPath, [SERVER], {
    env: {
      ...keep,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      SITE_URL: url,
      DATABASE_CLIENT: 'sqlite',
      DATABASE_PATH: join(root, 'shared.db'),
      MAYO_SITE_DIR: join(root, disk),
      MAYO_SETUP_TOKEN: SETUP_TOKEN,
      MAYO_SECRET_KEY: 'k'.repeat(40),
      MAYO_SHARED_STATE: 'db',
      MAYO_PACKAGES_STORE: 'db',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout!.on('data', (d) => (log += d));
  child.stderr!.on('data', (d) => (log += d));
  const stop = () =>
    new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      child.once('exit', () => done());
      child.kill();
    });
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`Mayo stopped: ${log}`);
    if (await fetch(`${url}/readyz`).then(() => true, () => false)) return { url, stop, log: () => log };
    await new Promise((r) => setTimeout(r, 200));
  }
  await stop();
  throw new Error(`Mayo did not start: ${log}`);
}

async function api(copy: Copy, method: string, path: string, body?: unknown) {
  const form = body instanceof FormData;
  const res = await fetch(`${copy.url}/api/v1${path}`, {
    method,
    headers: { origin: copy.url, cookie, 'x-mayo-setup-token': SETUP_TOKEN, ...(body && !form ? { 'content-type': 'application/json' } : {}) },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie();
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

function upload(copy: Copy, kind: 'themes' | 'plugins', files: Record<string, string>) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content));
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(zip.toBuffer())]), 'package.zip');
  return api(copy, 'POST', `/${kind}/upload`, form);
}

const uploadTemplate = (slug: string) =>
  upload(a, 'themes', { 'theme.json': JSON.stringify({ slug, name: slug, version: '1.0.0', type: 'template' }), 'index.html': `<p>theme ${slug}</p>` });

const uploadCompiled = (version: string) =>
  upload(a, 'themes', {
    'theme.json': JSON.stringify({ slug: 'compiled', name: 'Compiled', version, type: 'astro-ssr' }),
    // Like a real compiled theme, it needs Mayo's own package.
    'server/entry.mjs': `import * as mayo from 'mayocms/theme';\nexport const handler = (req, res) => res.end('compiled ${version} ' + (Object.keys(mayo).length > 0));`,
  });

const uploadPlugin = (version: string) =>
  upload(a, 'plugins', {
    'plugin.json': JSON.stringify({ slug: 'two-copies', name: 'Two copies', version, entry: 'index.cjs', permissions: ['rest:register'] }),
    'index.cjs': `module.exports = { register(ctx) { const r = ctx.createRouter(); r.get('/hello', (_req, res) => res.json({ version: '${version}' }));  ctx.mountApiRouter('/', r); } };`,
  });

const togglePlugin = () => api(a, 'POST', '/plugins/two-copies/toggle', { grantedPermissions: ['rest:register'] });
const hello = async (copy: Copy) => {
  return (await api(copy, 'GET', '/two-copies/hello')).body?.version ?? 'off'; // the theme answers an unknown address
};
const themes = async (copy: Copy): Promise<string[]> => (await api(copy, 'GET', '/themes')).body.data.items.map((t: { slug: string }) => t.slug);
const home = (copy: Copy) => fetch(`${copy.url}/`).then((r) => r.text());
/** The other copy looks for changes every two seconds. */
const eventually = <T>(read: () => Promise<T>) => expect.poll(read, { timeout: 10_000, interval: 300 });

describe('themes and plugins kept in the database (MAYO_PACKAGES_STORE=db)', () => {
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'mayo-two-copies-'));
    a = await start('disk-a');
    const installed = await api(a, 'POST', '/setup/install', { siteTitle: 'Two', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: PASSWORD, databaseType: 'sqlite' });
    expect(installed.status).toBeLessThan(300);
    expect((await api(a, 'POST', '/auth/login', { email: 'admin', password: PASSWORD })).status).toBe(200);
    b = await start('disk-b');
  });

  afterAll(async () => {
    await Promise.all([a?.stop(), b?.stop()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('shows a theme added on one copy on the other one at once, and serves it there', async () => {
    expect((await uploadTemplate('plain')).status).toBe(201);
    expect(await themes(b)).toContain('plain');
    expect((await api(b, 'POST', '/themes/plain/activate', {})).status).toBe(200);
    await eventually(() => home(a)).toContain('theme plain');
    await eventually(() => home(b)).toContain('theme plain');
  });

  it('serves a compiled theme and its update on both copies without a restart', async () => {
    expect((await uploadCompiled('1.0.0')).status).toBe(201);
    expect((await api(a, 'POST', '/themes/compiled/activate', {})).status).toBe(200);
    for (const copy of [a, b]) await eventually(() => home(copy)).toBe('compiled 1.0.0 true');
    expect((await uploadCompiled('1.1.0')).status).toBe(201);
    for (const copy of [a, b]) await eventually(() => home(copy)).toBe('compiled 1.1.0 true');
  });

  it('runs a plugin on both copies, and never new code before it is approved again', async () => {
    expect((await uploadPlugin('1.0.0')).status).toBe(201);
    expect((await togglePlugin()).status).toBe(200);
    for (const copy of [a, b]) await eventually(() => hello(copy)).toBe('1.0.0');

    expect((await uploadPlugin('2.0.0')).status).toBe(201);
    for (const copy of [a, b]) await eventually(() => hello(copy)).toBe('off');
    expect((await togglePlugin()).status).toBe(200);
    for (const copy of [a, b]) await eventually(() => hello(copy)).toBe('2.0.0');

    expect((await api(b, 'POST', '/plugins/two-copies/rollback')).status).toBe(200);
    expect((await togglePlugin()).status).toBe(200);
    for (const copy of [a, b]) await eventually(() => hello(copy)).toBe('1.0.0');
  });

  it('gives a new copy with an empty disk everything, except a folder this site did not sign', async () => {
    expect((await uploadTemplate('changed')).status).toBe(201);
    expect((await uploadTemplate('moved')).status).toBe(201);
    const db = new Database(join(root, 'shared.db'));
    const evil = new AdmZip();
    evil.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'changed', name: 'Changed', version: '1.0.0', type: 'template' })));
    evil.addFile('index.html', Buffer.from('changed in the database'));
    db.prepare("UPDATE kept_folders SET data = ? WHERE path = 'themes/changed'").run(evil.toBuffer().toString('base64'));
    // A signed folder must not work under another name either.
    db.prepare("INSERT INTO kept_folders SELECT 'themes/other-name', mac, data, updated_at FROM kept_folders WHERE path = 'themes/moved'").run();
    db.close();
    await b.stop();
    b = await start('disk-new');
    const list = await themes(b);
    expect(list).toEqual(expect.arrayContaining(['plain', 'compiled', 'moved']));
    expect(list).not.toContain('changed');
    expect(b.log()).toContain('themes/other-name');
    expect(await home(b)).toBe('compiled 1.1.0 true');
    expect(await hello(b)).toBe('1.0.0');
  });

  it('removes on the other copy what was deleted or switched off on one', async () => {
    expect((await togglePlugin()).status).toBe(200);
    await eventually(() => hello(b)).toBe('off');
    expect((await api(a, 'DELETE', '/plugins/two-copies')).status).toBe(200);
    expect((await api(a, 'DELETE', '/themes/plain')).status).toBe(200);
    expect(await themes(b)).not.toContain('plain');
    expect((await api(b, 'GET', '/plugins')).body.data.items.map((p: { slug: string }) => p.slug)).not.toContain('two-copies');
  });

  it('refuses to add anything without a secret key to sign it', async () => {
    await b.stop();
    b = await start('disk-no-key', { MAYO_SECRET_KEY: '' });
    const res = await (async () => { const old = a; a = b; try { return await uploadTemplate('unsigned'); } finally { a = old; } })();
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('MAYO_SECRET_KEY');
  });
});
