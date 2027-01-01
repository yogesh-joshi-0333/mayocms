import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { parseFieldSpecs, runCli } from '../../src/server/cli.js';

describe('item 11: make:model generator', () => {
  it('parses field specs and explains mistakes', () => {
    expect(parseFieldSpecs('price:number!,size:select(s|m|l),notes:textarea')).toEqual([
      { fieldKey: 'price', fieldType: 'number', isRequired: true },
      { fieldKey: 'size', fieldType: 'select', isRequired: false, options: ['s', 'm', 'l'] },
      { fieldKey: 'notes', fieldType: 'textarea', isRequired: false },
    ]);
    expect(() => parseFieldSpecs('price:money')).toThrow(/Unknown field type "money"/);
    expect(() => parseFieldSpecs('size:select')).toThrow(/needs options/);
    expect(() => parseFieldSpecs('Bad Name:text')).toThrow(/Invalid field/);
  });

  describe('on a real site', () => {
    let tempBaseDir: string;
    let dbPath: string;
    let server: Server;
    let baseUrl: string;
    let cookie = '';
    const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
    const post = (path: string, body: unknown) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(body),
      });

    beforeAll(async () => {
      tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-model-'));
      dbPath = join(tempBaseDir, 'data', 'mayo.db');
      process.env.MAYO_SITE_DIR = tempBaseDir;
      process.env.DATABASE_PATH = dbPath;
      resetRateLimiters();
      const app = await createApp({ logger: pino({ level: 'silent' }) });
      server = app.listen(0);
      await new Promise<void>((r) => server.once('listening', () => r()));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

    it('refuses before setup, then creates a usable model with fields', async () => {
      await expect(runCli(['make:model', 'product'], { baseDir: tempBaseDir, dbPath })).rejects.toThrow(/not set up yet/);

      await post('/api/v1/setup/install', {
        siteTitle: 'Shop',
        tagline: 't',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
      });
      const login = await post('/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
      cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

      // A site moved with only its database has no marker file: the command still knows it is set up.
      const marker = join(tempBaseDir, 'data', 'installed.lock');
      rmSync(marker);

      const out = await runCli(['make:model', 'product', '--fields', 'price:number!,size:select(s|m|l)'], {
        baseDir: tempBaseDir,
        dbPath,
      });
      expect(out).toContain("Created model 'product' with 2 field(s)");
      expect(existsSync(marker)).toBe(true);

      // Required field enforced by the content API.
      const missing = await post('/api/v1/content/product', { title: 'Mug', status: 'published' });
      expect(missing.status).toBe(400);

      const ok = await post('/api/v1/content/product', {
        title: 'Mug',
        slug: 'mug',
        status: 'published',
        customFields: { price: 12, size: 'm' },
      });
      expect(ok.status).toBe(201);
      const list = (await (await fetch(`${baseUrl}/api/v1/content/product`)).json()) as {
        data: { items: Array<{ title: string; customFields?: Record<string, unknown> }> };
      };
      expect(list.data.items[0]?.title).toBe('Mug');
      expect(list.data.items[0]?.customFields).toMatchObject({ price: 12, size: 'm' });

      await expect(runCli(['make:model', 'product'], { baseDir: tempBaseDir, dbPath })).rejects.toThrow();
    });
  });
});
