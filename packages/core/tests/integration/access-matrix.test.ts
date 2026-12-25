import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { apiRouter } from '../../src/server/routes/api.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// AUTH-TEST-001: every REST route is probed anonymously, as a subscriber and as a custom role that
// holds only posts:update + comments:moderate. The allow/deny outcome is compared to
// tests/fixtures/access-matrix.json, so a new route, or a lost guard, fails CI until the matrix is
// updated on purpose (regenerate with MAYO_WRITE_MATRIX=1).
const here = dirname(fileURLToPath(import.meta.url));
const MATRIX_FILE = join(here, '..', 'fixtures', 'access-matrix.json');
const API_SRC = join(here, '..', '..', 'src', 'server', 'routes', 'api.ts');
// Session lifecycle and pre-install routes are exercised by their own suites; probing them here
// would log the probe users out or hit login rate limits.
const SKIP = [/^\/auth\//, /^\/setup\//, /^\/payments\/webhooks\//];

interface RouteRef { method: string; path: string }

function collectRoutes(): RouteRef[] {
  const prefixes = [...readFileSync(API_SRC, 'utf8').matchAll(/router\.use\('(\/[a-z-]+)',/g)].map((m) => m[1] as string);
  const out: RouteRef[] = [];
  const root = apiRouter() as unknown as { stack: any[] };
  for (const layer of root.stack) {
    const sub = layer.handle?.stack as any[] | undefined;
    if (!sub) continue;
    const prefix = prefixes.find((p) => layer.matchers?.some((m: (s: string) => unknown) => m(`${p}/zz`)) && !layer.matchers?.some((m: (s: string) => unknown) => m('/__nomatch__')));
    if (!prefix) continue;
    for (const l of sub) {
      if (!l.route) continue;
      for (const method of Object.keys(l.route.methods)) {
        if (method === '_all') continue;
        const raw = String(l.route.path);
        const rel = raw === '/' ? '' : raw;
        out.push({ method: method.toUpperCase(), path: `${prefix}${rel}` });
      }
    }
  }
  return out.sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`));
}

describe('route x role access matrix', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      redirect: 'manual',
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body ?? {}),
    });
    await res.text();
    return res.status;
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
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-matrix-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'M', adminUsername: 'owner', adminEmail: 'owner@m.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@m.test', 'Password123');
    expect(await call('owner', 'POST', '/users/roles', { id: 'moderator', name: 'Moderator', permissions: ['posts:update', 'comments:moderate'] })).toBe(201);
    for (const [name, role] of [['sub', 'subscriber'], ['mod', 'moderator']] as const) {
      expect(await call('owner', 'POST', '/users', { username: name, email: `${name}@m.test`, displayName: name, password: 'Password123!', roleId: role })).toBe(201);
      await login(name, `${name}@m.test`, 'Password123!');
    }
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('matches the committed matrix for anonymous, subscriber and custom role', async () => {
    const routes = collectRoutes().filter((r) => !SKIP.some((s) => s.test(r.path)));
    expect(routes.length).toBeGreaterThan(100);
    const actual: Record<string, string> = {};
    for (const r of routes) {
      const url = r.path.replace(/:[A-Za-z]+/g, 'x').replace(/\*\w*/g, 'x');
      const cells: string[] = [];
      for (const who of ['', 'sub', 'mod']) {
        const status = await call(who, r.method, url);
        cells.push(status === 401 || status === 403 ? 'deny' : 'allow');
      }
      actual[`${r.method} ${r.path}`] = cells.join(',');
    }
    if (process.env.MAYO_WRITE_MATRIX === '1' || !existsSync(MATRIX_FILE)) {
      writeFileSync(MATRIX_FILE, `${JSON.stringify({ columns: ['anonymous', 'subscriber', 'custom:posts:update+comments:moderate'], routes: actual }, null, 2)}\n`);
    }
    const expected = (JSON.parse(readFileSync(MATRIX_FILE, 'utf8')) as { routes: Record<string, string> }).routes;
    const missing = Object.keys(actual).filter((k) => !(k in expected));
    const stale = Object.keys(expected).filter((k) => !(k in actual));
    const changed = Object.keys(actual).filter((k) => k in expected && expected[k] !== actual[k]).map((k) => `${k}: ${expected[k]} -> ${actual[k]}`);
    expect({ missing, stale, changed }).toEqual({ missing: [], stale: [], changed: [] });
  }, 300_000);

  it('custom role can moderate comments but not manage users', async () => {
    expect(await call('mod', 'GET', '/comments')).not.toBe(403);
    expect(await call('mod', 'GET', '/users')).toBe(403);
  });
});
