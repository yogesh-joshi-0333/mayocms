import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { sitemapXml } from '../../src/server/services/content/sitemap.js';
import { createForm, submitForm } from '../../src/plugins/form-builder/form-service.js';
import { exportPersonalData } from '../../src/server/services/privacy/personal-data.js';

describe('round-4 public/SEO/privacy', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r4-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    await runDialectMigrations(getDatabase());
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'R4', adminUsername: 'admin', adminEmail: 'a@r4.test', adminPassword: 'Password123' }),
    });
    const { db } = getDatabase();
    const { posts, users } = schemaFor(db);
    const [admin] = await execAll(db.select().from(users));
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const row = (id: string, slug: string, extra: Record<string, unknown> = {}) => ({
      id, postTypeSlug: 'post', title: `Title ${slug}`, slug,
      contentBlocks: JSON.stringify([{ type: 'paragraph', content: [{ type: 'text', text: `Body of ${slug}` }] }]),
      status: 'published' as const, authorId: admin!.id, publishedAt: now, createdAt: now, updatedAt: now, ...extra,
    });
    await execRun(db.insert(posts).values([
      row('r4a', 'open-post'),
      row('r4b', 'members-post', { visibility: 'members' }),
      row('r4c', 'future-post', { publishedAt: future }),
      row('r4d', 'second-post', { updatedAt: '2027-06-01T00:00:00.000Z' }),
    ]));
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('llms-full.txt: public text only, members/future excluded', async () => {
    const res = await fetch(`${baseUrl}/llms-full.txt`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('Body of open-post');
    expect(text).not.toContain('members-post');
    expect(text).not.toContain('future-post');
  });

  it('sitemap index carries a per-file lastmod', async () => {
    const xml = await sitemapXml('https://x.test', undefined, 2);
    expect(xml).toContain('<sitemapindex');
    expect(xml).toContain('<lastmod>');
    expect(xml).toContain('2027-06-01');
  });

  it('forms: phone/date/number/consent validated, hidden conditional not required or stored', async () => {
    const { db } = getDatabase();
    const form = await createForm(db, {
      name: 'R4 form',
      fields: [
        { key: 'kind', label: 'Kind', type: 'radio', required: true, options: ['a', 'other'] },
        { key: 'detail', label: 'Detail', type: 'text', required: true, showIf: { field: 'kind', equals: 'other' } },
        { key: 'phone', label: 'Phone', type: 'phone', required: false },
        { key: 'when', label: 'When', type: 'date', required: false },
        { key: 'count', label: 'Count', type: 'number', required: false, min: 1, max: 5 },
        { key: 'agree', label: 'I agree', type: 'consent', required: true },
      ],
    });
    const ok = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a', detail: 'sneaky', phone: '+91 98765 43210', when: '2026-02-28', count: '3', agree: 'yes' } });
    expect(ok.isSpam).toBe(false);
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'other', agree: 'yes' } })).rejects.toThrow(/Detail/);
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a', when: '2026-02-30', agree: 'yes' } })).rejects.toThrow(/date/);
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a', count: '9', agree: 'yes' } })).rejects.toThrow(/at most 5/);
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a' } })).rejects.toThrow(/I agree/);
  });

  it('privacy export names switched-off plugins with privacy hooks', async () => {
    const dir = join(siteDir, 'plugins', 'sleepy-stats');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
      slug: 'sleepy-stats', name: 'Sleepy Stats', version: '1.0.0',
      permissions: ['hooks:privacy_export_data', 'hooks:privacy_erase'],
    }));
    const { db } = getDatabase();
    const out = await exportPersonalData(db, 'nobody@r4.test');
    expect(out.inactivePluginsWithPrivacyHooks).toEqual([{ slug: 'sleepy-stats', name: 'Sleepy Stats' }]);
  });
});
