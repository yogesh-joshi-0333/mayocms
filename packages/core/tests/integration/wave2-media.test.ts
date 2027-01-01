import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { mediaAssets, menus, terms, users } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { findMediaReferrers, findUsedMediaIds } from '../../src/server/services/media/media-usage.js';
import { S3StorageProvider, VercelBlobStorageProvider } from '../../src/server/services/media/storage-provider.js';
import { normalizeEmbedUrl, oembedEndpointFor } from '../../src/server/services/content/embeds.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { notify, safeNotificationLink } from '../../src/server/services/notifications/notification-service.js';

// Wave-2 media/storage/embed/notifications leftovers (tasks 63, 72, 74, 79/80).
describe('wave2 media backend', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let adminId = '';
  const sent: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const db = () => getDatabase(process.env.DATABASE_PATH!).db;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wave2-media-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    setMailTransport(async (m) => { sent.push(m); return { sent: true }; });
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'W', adminUsername: 'owner', adminEmail: 'owner@w.test', adminPassword: 'SuperSecret123!' }),
    });
    const rows = await execAll(db().select({ id: users.id }).from(users));
    adminId = rows[0]!.id;
  });
  afterAll(async () => {
    setMailTransport(null);
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('task 63: a picture used by a menu, an avatar and a term description counts as used', async () => {
    const id = randomUUID();
    const url = `/uploads/2027/01/${id}.webp`;
    await execRun(db().insert(mediaAssets).values({
      id, fileName: `2027/01/${id}.webp`, originalName: 'hero.webp',
      mimeType: 'image/webp', fileSize: 10, variantsJson: '{}', uploadedBy: adminId, // variantsJson: NOT NULL on Postgres only
    }));
    await execRun(db().insert(menus).values({
      id: randomUUID(), name: 'Main', slug: 'wave2-main', location: 'header',
      itemsJson: JSON.stringify([{ id: '1', label: 'Home', url }]),
    }));
    await execRun(db().update(users).set({ avatarUrl: url }).where(eq(users.id, adminId)));
    await execRun(db().insert(terms).values({
      id: randomUUID(), taxonomySlug: 'category', name: 'Wave2', slug: 'wave2',
      description: `<img src="${url}">`,
    }));
    const referrers = await findMediaReferrers(db(), id);
    expect(referrers.map((r) => r.kind).sort()).toEqual(['avatar', 'menu', 'term']);
    expect((await findUsedMediaIds(db())).has(id)).toBe(true);
  });

  it('task 74: storage keys cannot climb out, and special characters stay in the address', async () => {
    const calls: string[] = [];
    const f = (async (u: string) => (calls.push(String(u)), new Response('', { status: 200 }))) as unknown as typeof fetch;
    const s3 = new S3StorageProvider(
      { endpoint: 'https://s3.test', region: 'us-east-1', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's', keyPrefix: 'site-a/' },
      f,
    );
    await expect(s3.putObject('../outside.webp', Buffer.from('x'), 'image/webp')).rejects.toThrow(/storage key/i);
    await expect(s3.deleteObject('2027/../../outside.webp')).rejects.toThrow(/storage key/i);
    await expect(s3.presignGet('../outside.webp')).rejects.toThrow(/storage key/i);
    expect(calls).toHaveLength(0);
    const link = await s3.putObject('2027/01/pic #1?.webp', Buffer.from('x'), 'image/webp');
    expect(calls[0]).toBe('https://s3.test/b/site-a/2027/01/pic%20%231%3F.webp');
    expect(link).toBe(calls[0]);
    const blob = new VercelBlobStorageProvider('store_abc123', async () => ({
      put: async () => ({}), del: async () => undefined,
    }) as never, f);
    await expect(blob.putObject('../outside.webp', Buffer.from('x'), 'image/webp')).rejects.toThrow(/storage key/i);
    expect(blob.getPublicUrl('2027/01/pic #1.webp')).toContain('/2027/01/pic%20%231.webp');
    // An older/imported key that already carries an escape is encoded once.
    expect(s3.getPublicUrl('2026/01/a%20b.jpg')).toBe('https://s3.test/b/site-a/2026/01/a%20b.jpg');
    expect(blob.getPublicUrl('2026/01/a%20b.jpg')).toContain('/2026/01/a%20b.jpg');
  });

  it('task 72: an unlisted Vimeo link keeps its hash in the embed and the oEmbed lookup', () => {
    expect(normalizeEmbedUrl('https://vimeo.com/123456789/abcdef1234')?.url)
      .toBe('https://player.vimeo.com/video/123456789?h=abcdef1234');
    expect(normalizeEmbedUrl('https://player.vimeo.com/video/123456789?h=abcdef1234')?.url)
      .toBe('https://player.vimeo.com/video/123456789?h=abcdef1234');
    expect(normalizeEmbedUrl('https://vimeo.com/123456789/not a hash!')).toBeNull();
    const endpoint = oembedEndpointFor('https://vimeo.com/123456789/abcdef1234');
    expect(decodeURIComponent(endpoint ?? '')).toContain('https://vimeo.com/123456789/abcdef1234');
  });

  it('tasks 79/80: a notice title with line breaks still emails, and control links are refused', async () => {
    expect(safeNotificationLink('/admin/tools\u0000x')).toBeNull();
    expect(safeNotificationLink('/%5cevil.example')).toBeNull();
    const before = sent.length;
    const result = await notify(db(), {
      userIds: [adminId], category: 'jobs',
      title: 'Job "nightly\r\nBcc: x@y.test" failed', body: 'See jobs.', link: '/admin/tools?tab=jobs',
    });
    expect(result.created).toBe(1);
    expect(result.emailed).toBe(1);
    expect(sent.length).toBe(before + 1);
    expect(sent[before]!.subject).not.toMatch(/[\r\n]/);
  });
});
