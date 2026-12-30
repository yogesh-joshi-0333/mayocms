import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 4: Media Pipeline & Post Revisions API', () => {
  let server: Server;
  let baseUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-media-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetLoginRateLimits();

    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Media Test Site',
        adminUsername: 'admin',
        adminEmail: 'admin@media.test',
        adminPassword: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@media.test', password: 'Password123' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;

    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('rejects spoofed non-image files via magic-byte inspection', async () => {
    const form = new FormData();
    const fakeImage = new Blob([Buffer.from('<html><script>alert(1)</script></html>')], {
      type: 'image/jpeg',
    });
    form.append('file', fakeImage, 'evil.jpg');

    const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('INVALID_FILE_TYPE');
  });

  it('rejects a corrupt image (valid PNG signature, broken data) with 400, not 500', async () => {
    const form = new FormData();
    // Real PNG magic bytes so the type check passes, followed by garbage the decoder can't read.
    const corrupt = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0x41)]);
    form.append('file', new Blob([corrupt], { type: 'image/png' }), 'broken.png');

    const res = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('INVALID_IMAGE');
  });

  it('processes PNG upload into WebP + 3 responsive variants, updates ALT text, and deletes cleanly', async () => {
    const pngBuffer = await sharp({
      create: {
        width: 120,
        height: 80,
        channels: 3,
        background: { r: 59, g: 130, b: 246 },
      },
    })
      .png()
      .toBuffer();

    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }), 'hero.png');
    form.append('altText', 'Blue hero banner');

    const uploadRes = await fetch(`${baseUrl}/api/v1/media/upload`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: form,
    });

    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as {
      data: {
        id: string;
        fileName: string;
        mimeType: string;
        altText: string;
        variants: { thumbnail: string; medium: string; large: string };
      };
    };

    expect(uploadBody.data.mimeType).toBe('image/webp');
    expect(uploadBody.data.altText).toBe('Blue hero banner');
    expect(uploadBody.data.variants.thumbnail).toContain('-thumb.webp');
    expect(uploadBody.data.variants.medium).toContain('-med.webp');
    expect(uploadBody.data.variants.large).toContain('-large.webp');

    const storedMain = join(tempBaseDir, 'uploads', uploadBody.data.fileName);
    expect(existsSync(storedMain)).toBe(true);

    // Update ALT text
    const patchRes = await fetch(`${baseUrl}/api/v1/media/${uploadBody.data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ altText: 'Updated banner alt' }),
    });
    expect(patchRes.status).toBe(200);

    // List media
    const listRes = await fetch(`${baseUrl}/api/v1/media?search=Updated`, {
      headers: { Cookie: adminCookie },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data: { items: Array<{ id: string }> } };
    expect(listBody.data.items).toHaveLength(1);

    // Delete media
    const delRes = await fetch(`${baseUrl}/api/v1/media/${uploadBody.data.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delRes.status).toBe(200);
    // The first delete moves it to the trash and keeps the bytes; the second one, on the trashed file, removes them.
    expect(existsSync(storedMain)).toBe(true);
    const purgeRes = await fetch(`${baseUrl}/api/v1/media/${uploadBody.data.id}?permanent=1`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(purgeRes.status).toBe(200);
    expect(existsSync(storedMain)).toBe(false);
  });

  it('archives published post revisions on edit and supports restoring a revision', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/content/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Original Published Title',
        status: 'published',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'V1 body' }] }],
      }),
    });
    expect(createRes.status).toBe(201);
    const postId = ((await createRes.json()) as { data: { post: { id: string } } }).data.post.id;

    // Edit published post -> archives V1
    const editRes = await fetch(`${baseUrl}/api/v1/content/post/${postId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Edited Title V2',
        contentBlocks: [{ type: 'paragraph', content: [{ type: 'text', text: 'V2 body' }] }],
      }),
    });
    expect(editRes.status).toBe(200);

    // List revisions
    const revRes = await fetch(`${baseUrl}/api/v1/content/post/${postId}/revisions`, {
      headers: { Cookie: adminCookie },
    });
    expect(revRes.status).toBe(200);
    const revBody = (await revRes.json()) as {
      data: { items: Array<{ id: string; title: string }> };
    };
    expect(revBody.data.items).toHaveLength(1);
    expect(revBody.data.items[0]?.title).toBe('Original Published Title');

    // Restore V1
    const restoreRes = await fetch(
      `${baseUrl}/api/v1/content/post/${postId}/revisions/${revBody.data.items[0]!.id}/restore`,
      { method: 'POST', headers: { Cookie: adminCookie } }
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as { data: { title: string } };
    expect(restoreBody.data.title).toBe('Original Published Title');
  });
});
