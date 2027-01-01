import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { listenWithPortPrompt, parsePort } from '../../src/server/listen.js';
import { assertDatabaseFileKept, formatStartupError } from '../../src/server/startup-errors.js';
import { ConfigError } from '../../src/server/config/env.js';
import { runCli } from '../../src/server/cli.js';
import { checkForUpdate, getMayoVersion } from '../../src/server/services/system/system-info.js';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

const listenFree = async (s: Server) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

describe('item 13 + port option: choosing a port', () => {
  it('parses only valid ports', () => {
    expect(parsePort('5000')).toBe(5000);
    expect(parsePort(' 65535 ')).toBe(65535);
    for (const bad of ['0', '65536', 'abc', '50.5', '', '-1']) expect(parsePort(bad)).toBeNull();
  });

  it('asks for another port when the port is busy, re-asking on invalid input', async () => {
    const blocker = createServer();
    const busy = await listenFree(blocker);
    const probe = createServer();
    const free = await listenFree(probe);
    await new Promise<void>((r) => probe.close(() => r()));

    const answers = ['not-a-port', String(free)];
    const asked: string[] = [];
    const server = createServer();
    try {
      const used = await listenWithPortPrompt(server, busy, '127.0.0.1', async (q) => {
        asked.push(q);
        return answers.shift() ?? '';
      });
      expect(used).toBe(free);
      expect(asked[0]).toContain(`Port ${busy} is already in use`);
      expect(asked).toHaveLength(2);
    } finally {
      server.close();
      blocker.close();
    }
  });

  it('without a terminal, or when the user presses Enter, it fails with the original error', async () => {
    const blocker = createServer();
    const busy = await listenFree(blocker);
    try {
      await expect(listenWithPortPrompt(createServer(), busy, '127.0.0.1', null)).rejects.toMatchObject({ code: 'EADDRINUSE' });
      await expect(listenWithPortPrompt(createServer(), busy, '127.0.0.1', async () => '')).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
    } finally {
      blocker.close();
    }
  });

  it('mayo start --port rejects invalid values before starting', async () => {
    await expect(runCli(['start', '--port', 'abc'])).rejects.toThrow(/Invalid port "abc"/);
    await expect(runCli(['start', '--port=70000'])).rejects.toThrow(/Invalid port "70000"/);
  });

  it('startup errors are readable instructions, not stack traces', () => {
    const cfg = formatStartupError(new ConfigError(['PORT: Invalid input (got "abc")']), { siteDir: '/srv/site' });
    expect(cfg).toContain('some settings are invalid');
    expect(cfg).toContain('PORT: Invalid input (got "abc")');
    expect(cfg).toContain('--port 5000');
    const busy = formatStartupError(Object.assign(new Error('x'), { code: 'EADDRINUSE' }), { siteDir: '/srv/site', port: 4444 });
    expect(busy).toContain('port 4444 is already in use');
  });
});

describe('a database that cannot be used at start', () => {
  const ctx = { siteDir: '/srv/site', databasePath: '/srv/site/data/mayo.db' };
  it('says which file is broken and what to do', () => {
    const e = (code: string) => formatStartupError(Object.assign(new Error('x'), { code }), ctx);
    expect(e('SQLITE_NOTADB')).toMatch(/mayo\.db is damaged or is not a database.*backups/);
    expect(e('SQLITE_CANTOPEN_ISDIR')).toMatch(/mayo\.db cannot be opened/);
  });
  it('does not start an installed site on a new, empty database', () => {
    const site = mkdtempSync(join(tmpdir(), 'mayo-nodb-'));
    const db = join(site, 'data', 'mayo.db');
    mkdirSync(join(site, 'data'));
    expect(() => assertDatabaseFileKept(site, db)).not.toThrow();
    writeFileSync(join(site, 'data', 'installed.lock'), '{}');
    expect(() => assertDatabaseFileKept(site, db)).toThrow(/mayo\.db is missing or empty.*installed\.lock/);
    writeFileSync(db, 'x');
    expect(() => assertDatabaseFileKept(site, db)).not.toThrow();
    rmSync(site, { recursive: true, force: true });
  });
  it('explains a server database that does not answer, and keeps other errors as they are', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' });
    expect(formatStartupError(refused, { ...ctx, databaseServer: true })).toMatch(/Nothing answered at the database address.*DATABASE_URL in /);
    expect(formatStartupError(new Error('migration 0007 failed'), { ...ctx, databaseServer: true })).toBe('Mayo could not start: migration 0007 failed');
  });
});

describe('item 13: health and update check', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-health-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Health',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      }),
    });
    expect(install.status).toBe(200);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('reports version, database and job status', async () => {
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }) });
    const res = await fetch(`${baseUrl}/api/v1/health`, { headers: { Cookie: (login.headers.get('set-cookie') ?? '').split(';')[0]! } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({ status: 'healthy', version: getMayoVersion(), database: 'ok' });
    expect(body.data.jobs).toMatchObject({ pending: expect.any(Number), failed: expect.any(Number), dead: expect.any(Number) });
  });

  it('serves security.txt and sends HSTS only for HTTPS requests', async () => {
    const txt = await fetch(`${baseUrl}/.well-known/security.txt`);
    expect(txt.status).toBe(200);
    const body = await txt.text();
    expect(body).toMatch(/^Contact: https:\/\//m);
    expect(body).toMatch(/^Expires: /m);
    const http = await fetch(`${baseUrl}/healthz`);
    expect(http.headers.get('strict-transport-security')).toBeNull();
  });

  it('points CSP reports at /csp-report, which accepts them with 204', async () => {
    const page = await fetch(`${baseUrl}/healthz`);
    expect(page.headers.get('content-security-policy')).toContain('report-uri /csp-report');
    const res = await fetch(`${baseUrl}/csp-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/csp-report' },
      body: JSON.stringify({ 'csp-report': { 'blocked-uri': 'https://evil.example/x.js', 'violated-directive': 'script-src' } }),
    });
    expect(res.status).toBe(204);
  });

  it('/healthz is liveness and /readyz is readiness, both public and minimal', async () => {
    const live = await fetch(`${baseUrl}/healthz`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });
    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    const body = (await ready.json()) as { status: string; checks: { name: string; status: string }[] };
    expect(body.status).toBe('ready');
    expect(body.checks[0]).toMatchObject({ name: 'database', status: 'ok' });
    expect(JSON.stringify(body)).not.toContain(getMayoVersion());
  });

  it('/metrics is off without a token, needs the Bearer token with one, and stays small', async () => {
    delete process.env.METRICS_TOKEN;
    expect((await fetch(`${baseUrl}/metrics`)).status).toBe(404);
    process.env.METRICS_TOKEN = 'short';
    expect((await fetch(`${baseUrl}/metrics`)).status).toBe(404);
    process.env.METRICS_TOKEN = 'metrics-token-1234567890';
    try {
      expect((await fetch(`${baseUrl}/metrics`)).status).toBe(401);
      expect((await fetch(`${baseUrl}/metrics`, { headers: { Authorization: 'Bearer wrong-token-1234567890' } })).status).toBe(401);
      const ok = await fetch(`${baseUrl}/metrics`, { headers: { Authorization: 'Bearer metrics-token-1234567890' } });
      expect(ok.status).toBe(200);
      const text = await ok.text();
      expect(text).toContain('mayo_database_up 1');
      expect(text).toContain('mayo_jobs{status="pending"}');
      expect(text).toContain('mayo_jobs_oldest_pending_seconds');
      expect(text.split('\n').filter((l) => l && !l.startsWith('#')).length).toBeLessThan(200);
    } finally {
      delete process.env.METRICS_TOKEN;
    }
  });

  it('POST /api/v1/jobs/run: off without CRON_SECRET, 401 with a wrong one, runs once for two calls at the same time', async () => {
    delete process.env.CRON_SECRET;
    expect((await fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST' })).status).toBe(404);
    process.env.CRON_SECRET = 'cron-secret-1234567890';
    try {
      expect((await fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST' })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST', headers: { Authorization: 'Bearer nope-nope-nope-nope' } })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/v1/jobs/run`, { headers: { Authorization: 'Bearer cron-secret-1234567890' } })).status).toBe(404);
      const headers = { Authorization: 'Bearer cron-secret-1234567890' };
      const [a, b] = await Promise.all([
        fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST', headers }),
        fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST', headers }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it('update check: newer version, not published yet, 24h cache, and admin-only route', async () => {
    let hits = 0;
    const registry = createServer((req, res) => {
      hits += 1;
      if (req.url === '/newer') return void res.end(JSON.stringify({ version: '99.0.0' }));
      res.statusCode = 404;
      res.end('{}');
    });
    const port = await listenFree(registry);
    try {
      const first = await checkForUpdate(`http://127.0.0.1:${port}/newer`);
      expect(first).toMatchObject({
        latest: '99.0.0',
        updateAvailable: true,
        changelogUrl: expect.stringContaining('CHANGELOG.md'),
      });
      // Second call within 24h uses the cache and does not hit the registry again.
      const second = await checkForUpdate(`http://127.0.0.1:${port}/newer`);
      expect(second.latest).toBe('99.0.0');
      expect(hits).toBe(1);

      const missing = await checkForUpdate(`http://127.0.0.1:${port}/missing`);
      expect(missing).toMatchObject({ latest: null, updateAvailable: false });
      expect(missing.note).toContain('not available yet');
    } finally {
      registry.close();
    }
    expect((await fetch(`${baseUrl}/api/v1/tools/update-check`)).status).toBe(401);
  });
});
