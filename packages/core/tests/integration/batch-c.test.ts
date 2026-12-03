import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import sharp from 'sharp';
import { getDatabase } from '../../src/server/db/client.js';
import { deleteMediaAsset, processAndStoreMedia } from '../../src/server/services/media/media-service.js';
import type { StorageProvider } from '../../src/server/services/media/storage-provider.js';
import { getPublishedPosts } from '../../src/server/services/content/public-content-service.js';

describe('media originals, S3-safe delete, srcset and relation fields (batch C)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const outbox: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-batch-c-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Media',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose test helper
  const json = async (r: Response) => (await r.json()) as { data: Record<string, any> };
  const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();

  it('keeps the original upload and deletes every stored file through the storage provider (S3-safe)', async () => {
    const stored = new Map<string, Buffer>();
    const fake: StorageProvider = {
      putObject: async (key, body) => {
        stored.set(key, body);
        return `https://cdn.example.com/${key}`;
      },
      deleteObject: async (key) => {
        stored.delete(key);
      },
    };
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const users = (await json(await send('GET', '/api/v1/users'))).data.items as Array<{ id: string }>;
    const asset = await processAndStoreMedia(db, { buffer: await png(2000, 1000), originalName: 'photo.png', uploadedBy: users[0]!.id, uploadsDir: join(tempBaseDir, 'uploads'), storage: fake });
    expect(asset.variants.original).toMatch(/-original\.png$/);
    expect([...stored.keys()].some((k) => k.endsWith('-original.png'))).toBe(true);
    expect(stored.size).toBe(5); // main, thumb, med, large, original

    await deleteMediaAsset(db, asset.id, join(tempBaseDir, 'uploads'), fake);
    expect(stored.size).toBe(0);
  });

  it('public images get a srcset built from the generated sizes', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(await png(1600, 900))], { type: 'image/png' }), 'wide.png');
    const up = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Cookie: cookie, Origin: baseUrl }, body: form });
    expect(up.status).toBe(201);
    const asset = (await up.json()) as { data: { url: string } };
    await send('POST', '/api/v1/content/post', {
      title: 'Pictures',
      slug: 'pictures',
      status: 'published',
      contentBlocks: [{ type: 'image', attrs: { src: asset.data.url, alt: 'A wide picture' } }],
    });
    const html = await (await fetch(`${baseUrl}/post/pictures`)).text();
    const img = /<img[^>]*alt="A wide picture"[^>]*>/.exec(html)?.[0] ?? '';
    expect(img).toMatch(/srcset="[^"]*-med\.webp 800w[^"]*-large\.webp 1400w/);
    expect(img).toMatch(/sizes="/);
  });

  it('relation fields resolve to the linked published posts on the public side only', async () => {
    const type = (await json(await send('POST', '/api/v1/schema/post-types', { slug: 'books', singularName: 'Book', pluralName: 'Books' }))).data.postType;
    await send('POST', `/api/v1/schema/post-types/${type.id}/fields`, { fieldKey: 'related', fieldLabel: 'Related', fieldType: 'relation', options: ['post'] });
    const pub = (await json(await send('POST', '/api/v1/content/post', { title: 'Public one', slug: 'public-one', status: 'published' }))).data.post.id as string;
    const draft = (await json(await send('POST', '/api/v1/content/post', { title: 'Secret draft', slug: 'secret-draft', status: 'draft' }))).data.post.id as string;
    const book = (await json(await send('POST', '/api/v1/content/books', { title: 'Book', slug: 'book', status: 'published', customFields: { related: [pub, draft] } }))).data.post.id as string;

    const [publicBook] = await getPublishedPosts('books', 5);
    expect(publicBook!.customFields.related).toEqual([{ id: pub, title: 'Public one', slug: 'public-one', url: '/post/public-one' }]);

    const admin = (await json(await send('GET', `/api/v1/content/books/${book}`))).data.post;
    expect(admin.customFields.related).toEqual([pub, draft]);
  });
});
