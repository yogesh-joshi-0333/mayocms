import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { enqueueJob, parseJobsAlertMinutes } from '../../src/server/services/jobs/job-queue.js';
import { parseSitemapExcludedPostTypes } from '../../src/server/services/content/sitemap.js';

// Tasks 149 (model plan), 117 (sitemap post-type exclusion), 161/163 (job
// inspector + oldest-pending alert), 164 (diagnostics bundle API).
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed API responses in assertions
type Json = { success: boolean; data?: any; error?: { code: string; message: string } };

describe('core ops/data batch (149/117/161/163/164)', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let admin = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (method: string, path: string, body?: unknown, cookie = admin) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-ops-data-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Ops',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    expect(install.status, JSON.stringify(install.json)).toBe(200);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    admin = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(admin).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('parses the two new settings defensively', () => {
    expect(parseSitemapExcludedPostTypes('Product, event,,product, bad slug!')).toEqual(['product', 'event']);
    expect(parseSitemapExcludedPostTypes('')).toEqual([]);
    expect(parseSitemapExcludedPostTypes(null)).toEqual([]);
    expect(parseJobsAlertMinutes(undefined)).toBe(60);
    expect(parseJobsAlertMinutes('0')).toBe(0);
    expect(parseJobsAlertMinutes('-5')).toBe(60);
    expect(parseJobsAlertMinutes('999999')).toBe(10080);
  });

  it('149: plan shows statements, impact and blockers, and applies nothing', async () => {
    const created = await send('POST', '/api/v1/schema/models', {
      slug: 'book',
      label: 'Book',
      fields: [
        { name: 'title', label: 'Title', type: 'text' },
        { name: 'code', label: 'Code', type: 'text' },
      ],
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const fields = created.json.data.fields as Array<{ id: string; name: string }>;
    const title = fields.find((f) => f.name === 'title')!;
    const code = fields.find((f) => f.name === 'code')!;
    for (const t of ['One', 'Two']) {
      const rec = await send('POST', '/api/v1/models/book', { title: t, code: 'same' });
      expect(rec.status, JSON.stringify(rec.json)).toBe(201);
    }
    const definition = (over: Record<string, unknown>) => ({
      slug: 'book',
      label: 'Book',
      fields: [
        { id: title.id, name: 'title', label: 'Title', type: 'text' },
        { id: code.id, name: 'code', label: 'Code', type: 'text' },
      ],
      ...over,
    });

    // Making code unique over duplicate values: blocker, no change applied.
    const dupPlan = await send('POST', '/api/v1/schema/models/book/plan', {
      ...definition({}),
      fields: [
        { id: title.id, name: 'title', label: 'Title', type: 'text' },
        { id: code.id, name: 'code', label: 'Code', type: 'text', unique: true },
      ],
    });
    expect(dupPlan.status, JSON.stringify(dupPlan.json)).toBe(200);
    expect(dupPlan.json.data.recordCount).toBe(2);
    expect(dupPlan.json.data.blockers.map((b: { message: string }) => b.message).join(' ')).toMatch(/duplicate/i);
    expect(dupPlan.json.data.statements.length).toBeGreaterThan(0);

    // Removing title: destructive with the rows holding data, confirm needed.
    const dropPlan = await send('POST', '/api/v1/schema/models/book/plan', {
      slug: 'book',
      label: 'Book',
      fields: [{ id: code.id, name: 'code', label: 'Code', type: 'text' }],
    });
    expect(dropPlan.json.data.requiresConfirm).toBe(true);
    expect(dropPlan.json.data.destructive).toHaveLength(1);
    expect(dropPlan.json.data.destructive[0].rowsAffected).toBe(2);
    expect(dropPlan.json.data.blockers).toEqual([]);

    // Type change and unknown field id are blockers, not thrown errors.
    const badPlan = await send('POST', '/api/v1/schema/models/book/plan', {
      slug: 'book',
      label: 'Book',
      fields: [
        { id: title.id, name: 'title', label: 'Title', type: 'number' },
        { id: 'no-such-id', name: 'extra', label: 'Extra', type: 'text' },
      ],
    });
    expect(badPlan.status).toBe(200);
    const codes = badPlan.json.data.blockers.map((b: { code: string }) => b.code);
    expect(codes).toContain('UNSUPPORTED_CHANGE');
    expect(codes).toContain('VALIDATION_ERROR');

    // Nothing was applied by any plan: definition and records are untouched.
    const after = await send('GET', '/api/v1/schema/models/book');
    expect(after.json.data.fields.map((f: { name: string }) => f.name).sort()).toEqual(['code', 'title']);
    expect(after.json.data.fields.find((f: { name: string }) => f.name === 'code').unique).toBeFalsy();
    const records = await send('GET', '/api/v1/models/book');
    expect(records.json.data.pagination.total).toBe(2);

    // Unknown model 404; signed-out callers are refused.
    expect((await send('POST', '/api/v1/schema/models/nope/plan', definition({}))).status).toBe(404);
    expect([401, 403]).toContain((await send('POST', '/api/v1/schema/models/book/plan', definition({}), '')).status);
  });

  it('117: excluded post types leave the sitemap, others stay', async () => {
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [adminRow] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const row = (id: string, type: string, slug: string) => ({
      id, postTypeSlug: type, title: slug, slug, contentBlocks: '[]',
      status: 'published' as const, authorId: adminRow!.id, publishedAt: now, createdAt: now, updatedAt: now,
    });
    await execRun(db.insert(posts).values([row('ops-p1', 'post', 'ops-visible-post'), row('ops-p2', 'page', 'ops-visible-page')]));

    let xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('ops-visible-post');
    expect(xml).toContain('ops-visible-page');

    const saved = await send('PATCH', '/api/v1/settings', { sitemapExcludedPostTypes: 'post' });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const settings = await send('GET', '/api/v1/settings');
    expect(settings.json.data.sitemapExcludedPostTypes).toBe('post');

    xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).not.toContain('ops-visible-post');
    expect(xml).toContain('ops-visible-page');

    // Junk values are refused by the settings schema.
    expect((await send('PATCH', '/api/v1/settings', { sitemapExcludedPostTypes: 'bad slug!' })).status).toBe(422);
    await send('PATCH', '/api/v1/settings', { sitemapExcludedPostTypes: '' });
    xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    expect(xml).toContain('ops-visible-post');
  });

  it('161/163/164: job inspector redacts, stats alert, diagnostics bundle has no secrets', async () => {
    const { db } = getDatabase();
    const old = new Date(Date.now() - 2 * 3600_000).toISOString();
    const job = await enqueueJob(db, {
      type: 'test:ops',
      payload: { postId: 'p1', apiToken: 'super-secret-value-123', nested: { password: 'hunter2-secret' } },
      runAt: old,
    });
    const inspected = await send('GET', `/api/v1/tools/jobs/${job.id}`);
    expect(inspected.status, JSON.stringify(inspected.json)).toBe(200);
    expect(inspected.json.data.job.payload.postId).toBe('p1');
    expect(JSON.stringify(inspected.json)).not.toContain('super-secret-value-123');
    expect(JSON.stringify(inspected.json)).not.toContain('hunter2-secret');
    expect((await send('GET', '/api/v1/tools/jobs/no-such-job')).status).toBe(404);
    expect([401, 403]).toContain((await send('GET', `/api/v1/tools/jobs/${job.id}`, undefined, '')).status);

    // Default threshold is 60 minutes; the job has waited about 2 hours.
    let stats = await send('GET', '/api/v1/tools/jobs/stats');
    expect(stats.json.data.stats.alertThresholdMinutes).toBe(60);
    expect(stats.json.data.stats.oldestPendingAlert).toBe(true);

    // Turning the warning off in settings clears the alert.
    await send('PATCH', '/api/v1/settings', { jobsOldestPendingAlertMinutes: 0 });
    stats = await send('GET', '/api/v1/tools/jobs/stats');
    expect(stats.json.data.stats.alertThresholdMinutes).toBe(0);
    expect(stats.json.data.stats.oldestPendingAlert).toBe(false);
    await send('PATCH', '/api/v1/settings', { jobsOldestPendingAlertMinutes: 60 });

    const diag = await send('GET', '/api/v1/tools/diagnostics');
    expect(diag.status, JSON.stringify(diag.json)).toBe(200);
    expect(diag.json.data.version).toBeTruthy();
    expect(diag.json.data.checks.some((c: { name: string }) => c.name === 'database')).toBe(true);
    expect(diag.json.data.bundle).toContain('settings present (names only)');
    expect(JSON.stringify(diag.json)).not.toContain('super-secret-value-123');
    expect([401, 403]).toContain((await send('GET', '/api/v1/tools/diagnostics', undefined, '')).status);
  });
});
