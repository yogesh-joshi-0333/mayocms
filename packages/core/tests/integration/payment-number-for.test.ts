import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { numberFor } from '../../src/server/services/payments/sequences.js';

// #119: a plugin asks for the number of one of its documents. The same key always gets the same number.

describe('numberFor (gapless numbers for plugins)', () => {
  let dir: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-numfor-'));
    mkdirSync(join(dir, 'data'), { recursive: true });
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'test.db');
    loadEnvConfig();
  });
  afterAll(() => {
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives the same number for the same key and the next one for a new key', async () => {
    const conn = getDatabase();
    expect(await numberFor(conn, 'shop', 'invoice', 'order-a')).toBe(1);
    expect(await numberFor(conn, 'shop', 'invoice', 'order-b')).toBe(2);
    expect(await numberFor(conn, 'shop', 'invoice', 'order-a')).toBe(1);
  });

  it('50 concurrent calls: no gaps, and a repeated key does not use a number', async () => {
    const conn = getDatabase();
    const keys = Array.from({ length: 50 }, (_, i) => `c-${i % 25}`);
    const got = await Promise.all(keys.map((k) => numberFor(conn, 'shop', 'receipt', k)));
    const distinct = [...new Set(got)].sort((a, b) => a - b);
    expect(distinct).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(got[0]).toBe(got[25]);
  });

  it('keeps plugins apart and refuses bad names and keys', async () => {
    const conn = getDatabase();
    expect(await numberFor(conn, 'courses', 'invoice', 'order-a')).toBe(1);
    await expect(numberFor(conn, 'shop', 'Bad Name', 'k')).rejects.toThrow(/sequence name/i);
    await expect(numberFor(conn, 'shop', 'invoice', '')).rejects.toThrow(/key/i);
    await expect(numberFor(conn, 'shop', 'invoice', 'x'.repeat(200))).rejects.toThrow(/key/i);
  });
});
