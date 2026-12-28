import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runCli } from '../../src/server/cli.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// The "Package and publish" page must work as written: its commands pack, sign and list a plugin, and a
// site that trusts the key installs it from a catalogue built from the page's own entry.json.
const repo = resolve(import.meta.dirname, '../../../..');
const page = readFileSync(join(repo, 'docs', 'site', 'src', 'content', 'docs', 'plugins', 'package-and-publish.mdx'), 'utf8');

function codeBlock(title: string): string {
  const escaped = title.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const match = page.match(new RegExp('^```\\w+ title="' + escaped + '"\\n([\\s\\S]*?)\\n```', 'm'));
  if (!match) throw new Error(`No code block titled ${title}`);
  return match[1]!;
}

/** `npm run cli -- <args>` lines from the page, in order. */
const commands = [...page.matchAll(/^npm run cli -- (.+)$/gm)].map((m) => m[1]!.trim().split(/\s+/));

describe('docs: package and publish', () => {
  let siteDir: string;
  let authorDir: string;
  let server: Server;
  let baseUrl: string;
  let registry: Server;
  let registryUrl: string;
  let cookie = '';
  let catalog: unknown = { items: [] };
  let zip = Buffer.alloc(0);
  const prev = {
    site: process.env.MAYO_SITE_DIR,
    db: process.env.DATABASE_PATH,
    url: process.env.MARKETPLACE_URL,
    keys: process.env.MAYO_MARKETPLACE_KEYS,
  };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const post = (path: string, body: unknown = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  const cli = (args: string[]) => runCli(args, { baseDir: authorDir });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-publish-site-'));
    authorDir = mkdtempSync(join(tmpdir(), 'mayo-publish-author-'));
    registry = createServer((req, res) => {
      if (req.url === '/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(catalog));
      } else if (req.url === '/hello-kit-1.0.0.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(zip);
      } else {
        res.writeHead(404).end();
      }
    });
    registry.listen(0, '127.0.0.1');
    await new Promise<void>((r) => registry.once('listening', () => r()));
    registryUrl = `http://127.0.0.1:${(registry.address() as AddressInfo).port}`;
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MARKETPLACE_URL = `${registryUrl}/catalog.json`;
    resetRateLimiters();
  });

  afterAll(() => {
    server?.close();
    registry?.close();
    closeDatabase();
    restore('MAYO_SITE_DIR', prev.site);
    restore('DATABASE_PATH', prev.db);
    restore('MARKETPLACE_URL', prev.url);
    restore('MAYO_MARKETPLACE_KEYS', prev.keys);
    loadEnvConfig(true);
    publicRouteCache.invalidateAll();
    for (const d of [siteDir, authorDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists the commands in the order an author runs them', () => {
    expect(commands.map((c) => c[0])).toEqual(['scaffold:plugin', 'plugin:certify', 'plugin:pack', 'marketplace:keygen', 'marketplace:sign', 'marketplace:sign-entry']);
  });

  it('pack -> keygen -> sign -> entry -> sign-entry -> install from the catalogue', async () => {
    const [scaffold, certify, pack, keygen, signZip, signEntry] = commands as [string[], string[], string[], string[], string[], string[]];
    await cli(scaffold);
    // Paths on the page are relative to the Mayo folder; the test's author folder stands in for it.
    const at = (p: string) => resolve(authorDir, p);
    expect(await cli([certify[0]!, at(certify[1]!)])).toContain("CERTIFIED plugin hello-kit");
    expect(await cli([pack[0]!, at(pack[1]!), pack[2]!, at(pack[3]!)])).toContain("Packed plugin 'hello-kit'");
    zip = readFileSync(at('hello-kit-1.0.0.zip'));

    const keyOut = await cli(keygen);
    const publicLine = /MAYO_MARKETPLACE_KEYS: (\S+)/.exec(keyOut)![1]!;
    expect(publicLine.startsWith(`${keygen[1]}:`)).toBe(true);
    writeFileSync(at(`${keygen[1]}.pem`), keyOut.slice(keyOut.indexOf('-----BEGIN')));

    const signed = await cli([signZip[0]!, at(signZip[1]!), signZip[2]!, at(signZip[3]!)]);
    const sha256 = /sha256: (\S+)/.exec(signed)![1]!;
    const signature = /signature: (\S+)/.exec(signed)![1]!;

    const entry = JSON.parse(
      codeBlock('entry.json')
        .replace('<sha256 from marketplace:sign>', sha256)
        .replace('<signature from marketplace:sign>', signature)
        .replace('https://example.com/', `${registryUrl}/`),
    ) as Record<string, unknown>;
    const manifest = JSON.parse(readFileSync(at('plugins/hello-kit/plugin.json'), 'utf8')) as { permissions: string[]; version: string };
    expect(entry.permissions).toEqual(manifest.permissions);
    expect(entry.version).toBe(manifest.version);
    writeFileSync(at('entry.json'), JSON.stringify(entry));
    const metaSignature = /metaSignature: (\S+)/.exec(await cli([signEntry[0]!, at(signEntry[1]!), signEntry[2]!, at(signEntry[3]!)]))![1]!;
    catalog = { items: [{ ...entry, metaSignature }] };

    // The site from the .env block: trusts the publisher key and reads this catalogue.
    process.env.MAYO_MARKETPLACE_KEYS = publicLine;
    loadEnvConfig(true);
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await post('/api/v1/setup/install', { siteTitle: 'Publish Site', adminUsername: 'admin', adminEmail: 'admin@publish.test', adminPassword: 'Password123' })).status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin@publish.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // The signed entry is listed (not dropped as forged) and shown as signed by the author's key.
    const cat = (await (await fetch(`${baseUrl}/api/v1/marketplace/catalog`, { headers: { Cookie: cookie } })).json()) as {
      data: { items: Array<{ slug: string; signedBy: string | null }> };
    };
    expect(cat.data.items.map((i) => [i.slug, i.signedBy])).toEqual([['hello-kit', keygen[1]]]);

    const res = await post('/api/v1/marketplace/install', { slug: 'hello-kit', kind: 'plugin' });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { data: { signedBy: string } }).data.signedBy).toBe(keygen[1]);
    expect((await post('/api/v1/plugins/hello-kit/toggle', { grantedPermissions: manifest.permissions })).status).toBe(200);
    const hello = await fetch(`${baseUrl}/api/v1/hello-kit/hello`);
    expect(await hello.json()).toEqual({ plugin: 'hello-kit', ok: true });
  });
});
