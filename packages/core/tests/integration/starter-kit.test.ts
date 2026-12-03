import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runCli } from '../../src/server/cli.js';

describe('F16: scaffolded starter theme and plugin work out of the box', () => {
  let tempBaseDir: string;
  let dbPath: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-starter-'));
    dbPath = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = dbPath;
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect(
      (
        await post('/api/v1/setup/install', {
          siteTitle: 'Starter Site',
          tagline: 'Hello starters',
          adminUsername: 'admin',
          adminEmail: 'admin@example.com',
          adminPassword: 'SuperSecret123!',
          databaseType: 'sqlite',
          branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
        })
      ).status
    ).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    await post('/api/v1/themes/default/activate');
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('starter plugin declares its permissions, activates in the sandbox and serves its route', async () => {
    expect(await runCli(['scaffold:plugin', 'hello-kit'], { baseDir: tempBaseDir, dbPath })).toContain('Scaffolded plugin');
    const manifest = JSON.parse(readFileSync(join(tempBaseDir, 'plugins', 'hello-kit', 'plugin.json'), 'utf8')) as {
      permissions: string[];
    };
    expect(manifest.permissions).toEqual(['hooks:save_post', 'hooks:the_content', 'rest:register']);

    // The plugin list discovers it from the site folder.
    const list = await fetch(`${baseUrl}/api/v1/plugins`, { headers: { Cookie: cookie } });
    expect(JSON.stringify(await list.json())).toContain('hello-kit');

    const toggle = await post('/api/v1/plugins/hello-kit/toggle', { grantedPermissions: manifest.permissions });
    expect(toggle.status).toBe(200);
    const hello = await fetch(`${baseUrl}/api/v1/hello-kit/hello`);
    expect(hello.status).toBe(200);
    expect(await hello.json()).toEqual({ plugin: 'hello-kit', ok: true });
  });

  it('starter theme activates and renders the home page and full post bodies', async () => {
    expect(await runCli(['scaffold:theme', 'starter-kit'], { baseDir: tempBaseDir, dbPath })).toContain('Scaffolded theme');
    const created = await post('/api/v1/content/post', {
      title: 'Starter Post',
      slug: 'starter-post',
      status: 'published',
      contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'Full body text <script>x</script>' }] }],
    });
    expect(created.status).toBe(201);

    expect((await post('/api/v1/themes/starter-kit/activate')).status).toBe(200);

    const home = await (await fetch(`${baseUrl}/`)).text();
    expect(home).toContain('<title>Starter Site</title>');
    expect(home).toContain('Hello starters');
    expect(home).toContain('/theme-assets/style.css');

    const page = await (await fetch(`${baseUrl}/post/starter-post`)).text();
    expect(page).toContain('Starter Post');
    expect(page).toContain('Full body text');
    expect(page).not.toContain('<script>x</script>');

    expect((await fetch(`${baseUrl}/theme-assets/style.css`)).status).toBe(200);
  });
});
