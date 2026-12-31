import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { tinyM4a, tinyMp3 } from '../helpers/audio-fixtures.js';

// W13 (owner-approved 2026-12-24): MP3 and M4A/MP4 audio uploads, checked by content, stored under a random name,
// served with the audio type and nosniff; the CSP lets <audio> play files from this site only.
describe('audio uploads (W13)', () => {
  let site: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, audio: process.env.MAX_AUDIO_UPLOAD_SIZE_MB };

  const upload = async (buffer: Buffer, name: string, type: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)], { type }), name);
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    return { status: res.status, body: (await res.json()) as { data?: { url: string; fileName: string; mimeType: string; fileSize: number }; error?: { code: string } } };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-audio-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.MAX_AUDIO_UPLOAD_SIZE_MB = '1';
    loadEnvConfig(true);
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await send('/api/v1/setup/install', { siteTitle: 'A', adminUsername: 'admin', adminEmail: 'a@e.test', adminPassword: 'Password123' });
    cookie = ((await send('/api/v1/auth/login', { email: 'admin', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  }, 120_000);

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAX_AUDIO_UPLOAD_SIZE_MB', prev.audio]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('stores a valid MP3 under a random name and serves it as audio/mpeg with nosniff', async () => {
    const mp3 = tinyMp3();
    const { status, body } = await upload(mp3, 'My Episode.mp3', 'audio/mpeg');
    expect(status).toBe(201);
    expect(body.data!.mimeType).toBe('audio/mpeg');
    expect(body.data!.fileSize).toBe(mp3.length);
    expect(body.data!.fileName).toMatch(/^\d{4}\/\d{2}\/[0-9a-f-]{36}\.mp3$/);
    const res = await fetch(`${baseUrl}${body.data!.url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).equals(mp3)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('refuses a file the host antivirus flags, when a scanner exists', async () => {
    const scanner = join(site, 'fake-av.sh');
    writeFileSync(scanner, '#!/bin/sh\nexit 1\n');
    chmodSync(scanner, 0o755);
    process.env.AV_SCANNER_PATH = scanner;
    try {
      const { status, body } = await upload(tinyMp3(), 'flagged.mp3', 'audio/mpeg');
      expect(status).toBe(400);
      expect(body.error?.code).toBe('INFECTED_FILE');
    } finally {
      delete process.env.AV_SCANNER_PATH;
    }
  });

  it.skipIf(process.platform === 'win32')('MEDIA_REQUIRE_AV=1 refuses uploads when the scanner is unavailable or fails', async () => {
    const scanner = join(site, 'broken-av.sh');
    writeFileSync(scanner, '#!/bin/sh\nexit 2\n');
    chmodSync(scanner, 0o755);
    process.env.AV_SCANNER_PATH = scanner;
    process.env.MEDIA_REQUIRE_AV = '1';
    try {
      const { status, body } = await upload(tinyMp3(), 'needs-scan.mp3', 'audio/mpeg');
      expect(status).toBe(503);
      expect(body.error?.code).toBe('AV_UNAVAILABLE');
      const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).png().toBuffer();
      const img = await upload(png, 'pic.png', 'image/png');
      expect(img.status).toBe(503);
    } finally {
      delete process.env.AV_SCANNER_PATH;
      delete process.env.MEDIA_REQUIRE_AV;
    }
  });

  it('stores audio-only M4A and MP4 files as .m4a audio/mp4', async () => {
    for (const [name, type] of [['talk.m4a', 'audio/x-m4a'], ['talk.mp4', 'video/mp4'], ['talk.m4a', '']] as const) {
      const { status, body } = await upload(tinyM4a(), name, type || 'application/octet-stream');
      expect(status, `${name} ${type}`).toBe(201);
      expect(body.data!.mimeType).toBe('audio/mp4');
      expect(body.data!.fileName).toMatch(/\.m4a$/);
      const res = await fetch(`${baseUrl}${body.data!.url}`);
      expect(res.headers.get('content-type')).toBe('audio/mp4');
    }
  });

  it('refuses fake and disguised files', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).png().toBuffer();
    const cases: Array<[string, Buffer, string, string]> = [
      ['HTML named .mp3', Buffer.from('<!doctype html><script>alert(1)</script>'.padEnd(200)), 'evil.mp3', 'audio/mpeg'],
      ['JS named .mp3', Buffer.from('alert(document.cookie);'.padEnd(200)), 'evil.mp3', 'audio/mpeg'],
      ['SVG named .mp3', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'.padEnd(200)), 'evil.mp3', 'audio/mpeg'],
      ['SVG with a declared audio type', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'.padEnd(200)), 'evil.svg', 'audio/mpeg'],
      ['ELF named .mp3', Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(200)]), 'evil.mp3', 'audio/mpeg'],
      ['EXE named .m4a', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)]), 'evil.m4a', 'audio/mp4'],
      ['MP3 followed by HTML', Buffer.concat([tinyMp3(), Buffer.from('<html><body>x</body></html>')]), 'poly.mp3', 'audio/mpeg'],
      ['MP3 with a declared PNG type', tinyMp3(), 'ok.mp3', 'image/png'],
      ['MP3 with a .php inner extension', tinyMp3(), 'shell.php.mp3', 'audio/mpeg'],
      ['MP3 content named .m4a', tinyMp3(), 'wrong.m4a', 'audio/mp4'],
      ['truncated MP4', tinyM4a().subarray(0, -20), 'cut.m4a', 'audio/mp4'],
      ['MP4 with no audio track', tinyM4a({ handlers: ['text'] }), 'subs.m4a', 'audio/mp4'],
      ['oversized MP3 (cap 1 MB)', tinyMp3({ frames: 2600 }), 'long.mp3', 'audio/mpeg'],
    ];
    for (const [label, buf, name, type] of cases) {
      const { status, body } = await upload(buf, name, type);
      expect(status, label).toBeGreaterThanOrEqual(400);
      expect(status, label).toBeLessThan(500);
      expect(body.data, label).toBeUndefined();
    }
    // A video-only MP4 is no longer refused as audio: task 72 accepts it as a
    // video upload, stored as video/mp4 under a random .mp4 name.
    const clip = await upload(tinyM4a({ handlers: ['vide'] }), 'clip.mp4', 'video/mp4');
    expect(clip.status).toBe(201);
    expect(clip.body.data!.mimeType).toBe('video/mp4');
    expect(clip.body.data!.fileName).toMatch(/\.mp4$/);
    // PNG named .mp3 is still just a picture (the name is never trusted): it goes through the image pipeline.
    const asImage = await upload(png, 'pic.mp3', 'audio/mpeg');
    expect(asImage.status).toBe(201);
    expect(asImage.body.data!.mimeType).toBe('image/webp');
  });

  it('sends media-src \'self\' in the CSP', async () => {
    const csp = (await fetch(`${baseUrl}/api/v1/health`)).headers.get('content-security-policy') ?? '';
    expect(csp).toContain("media-src 'self'");
  });
});
