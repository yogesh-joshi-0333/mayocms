import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Phase 2 (#29, SEC-009/010): GIF originals are re-encoded, SVG is sanitized-only (owner decision 2026-12-29),
// PDFs with appended payloads are refused, and /uploads answers with safe headers.
describe('media upload safety (phase 2)', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const upload = async (buffer: Buffer, name: string, type: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type }), name);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return { status: res.status, body: (await res.json()) as { data?: { url: string; variants?: { original?: string } }; error?: { message?: string } } };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-media-safety-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await send('/api/v1/setup/install', { siteTitle: 'M', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123' });
    const login = await send('/api/v1/auth/login', { email: 'admin', password: 'Password123' });
    cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('re-encodes a GIF original: comment and appended payload are gone, animation stays', async () => {
    const frame = (background: string) => sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
    const gif = await sharp([await frame('#ff0000'), await frame('#0000ff')], { join: { animated: true } }).gif().toBuffer();
    // A GIF comment extension after the header/screen descriptor/colour table (19 bytes
    // in this fixture), plus a script appended after the trailer.
    const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 11]), Buffer.from('GIF-SECRET!', 'latin1'), Buffer.from([0x00])]);
    const poisoned = Buffer.concat([gif.subarray(0, 19), comment, gif.subarray(19), Buffer.from('<script>alert(1)</script>')]);
    expect(poisoned.toString('latin1')).toContain('GIF-SECRET!');

    const { status, body } = await upload(poisoned, 'anim.gif', 'image/gif');
    expect(status).toBe(201);
    const res = await fetch(`${baseUrl}${body.data!.variants!.original!}`);
    const original = Buffer.from(await res.arrayBuffer());
    expect(original.toString('latin1')).not.toContain('GIF-SECRET!');
    expect(original.toString('latin1')).not.toContain('<script>');
    expect((await sharp(original, { animated: true }).metadata()).pages).toBe(2);
    // SEC-009: image uploads carry nosniff and a sandbox CSP.
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('keeps every frame of an animated WebP original', async () => {
    const frame = (background: string) => sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
    const webp = await sharp([await frame('#ff0000'), await frame('#0000ff')], { join: { animated: true } }).webp().toBuffer();
    const { status, body } = await upload(webp, 'anim.webp', 'image/webp');
    expect(status).toBe(201);
    const original = Buffer.from(await (await fetch(`${baseUrl}${body.data!.variants!.original!}`)).arrayBuffer());
    expect((await sharp(original, { animated: true }).metadata()).pages).toBe(2);
  });

  it('accepts an SVG sanitized-only: script and handlers are stripped, served sandboxed', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>');
    const { status, body } = await upload(svg, 'logo.svg', 'image/svg+xml');
    expect(status).toBe(201);
    const res = await fetch(`${baseUrl}${body.data!.url}`);
    const text = await res.text();
    expect(text).toContain('<rect');
    expect(text.toLowerCase()).not.toContain('<script');
    expect(text.toLowerCase()).not.toContain('onload');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('refuses a PDF with data appended after %%EOF, serves a clean PDF inline with nosniff', async () => {
    const clean = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
    const poisoned = Buffer.concat([clean, Buffer.from('<script>alert(1)</script>')]);
    const bad = await upload(poisoned, 'doc.pdf', 'application/pdf');
    expect(bad.status).toBe(400);
    expect(bad.body.error?.message).toMatch(/after its end marker/);

    const good = await upload(clean, 'doc.pdf', 'application/pdf');
    expect(good.status).toBe(201);
    const res = await fetch(`${baseUrl}${good.body.data!.url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toBe('inline');
  });

  it('refuses a risky inner extension in an image name', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00ff00' } }).png().toBuffer();
    const { status, body } = await upload(png, 'shell.php.png', 'image/png');
    expect(status).toBe(415);
    expect(body.error?.message).toMatch(/second, unsafe extension/);
  });
});
