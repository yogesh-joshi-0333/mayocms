import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, schemaFor, type DatabaseConnection } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import { describePluginDeclarations } from '../../src/server/services/plugins/plugin-declarations.js';
import { safePluginFetch } from '../../src/server/services/plugins/plugin-http.js';
import {
  isValidPluginDataKey,
  pluginFilesMaxBytes,
  pluginStorageMaxBytes,
  secretHostsAllow,
} from '../../src/server/services/plugins/plugin-limits.js';
import { deletePluginStorageValue, setPluginOptionValue, setPluginStorageValue } from '../../src/server/services/plugins/plugin-data.js';
import { listPluginFiles, putPluginFile } from '../../src/server/services/plugins/plugin-files.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const base = { slug: 'pay', name: 'Pay', version: '1.0.0', entry: 'index.cjs' };
const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('Audit 213: a declared secret can be tied to the hosts it may be sent to', () => {
  it('accepts exact hosts (normalised) and rejects schemes, paths, wildcards and bad ports', () => {
    const ok = PluginManifestSchema.parse({
      ...base,
      secrets: [{ name: 'api-key', label: 'API key', hosts: ['API.Example.com', 'pay.example.com:8443'] }],
    });
    expect(ok.secrets?.[0]?.hosts).toEqual(['api.example.com', 'pay.example.com:8443']);
    for (const bad of ['https://api.example.com', 'api.example.com/pay', '*.example.com', 'api.example.com:0', 'api.example.com:99999', 'user@api.example.com', '']) {
      expect(
        PluginManifestSchema.safeParse({ ...base, secrets: [{ name: 'api-key', label: 'API key', hosts: [bad] }] }).success,
        bad
      ).toBe(false);
    }
    expect(
      PluginManifestSchema.safeParse({ ...base, secrets: [{ name: 'a', label: 'x', hosts: ['a.example.com', 'A.example.com'] }] }).success
    ).toBe(false);
    // The default HTTPS port is dropped by URL.host, so :443 normalises away
    // (otherwise that secret could never be sent); other ports stay.
    const port443 = PluginManifestSchema.parse({
      ...base,
      secrets: [{ name: 'api-key', label: 'API key', hosts: ['api.example.com:443'] }],
    });
    expect(port443.secrets?.[0]?.hosts).toEqual(['api.example.com']);
  });

  it('names the hosts on the consent screen', () => {
    const out = describePluginDeclarations(
      PluginManifestSchema.parse({ ...base, secrets: [{ name: 'api-key', label: 'API key', hosts: ['api.example.com'] }] })
    );
    expect(out[0]?.items[0]).toContain('only sent to api.example.com');
    // With secrets:read the plugin can read the raw value, so hosts only
    // bind the placeholder: the consent text must not promise more.
    const readable = describePluginDeclarations(
      PluginManifestSchema.parse({
        ...base,
        permissions: ['secrets:read', 'http:fetch:api.example.com'],
        secrets: [{ name: 'api-key', label: 'API key', hosts: ['api.example.com'] }],
      })
    );
    const line = readable.find((d) => d.kind === 'secrets')?.items[0] ?? '';
    expect(line).toContain('placeholder only sent to api.example.com');
    expect(line).toContain('secrets:read');
    expect(line).not.toContain('; only sent to');
  });

  it('secretHostsAllow: no declaration keeps the old behaviour, a list is exact', () => {
    expect(secretHostsAllow(undefined, 'anything.example.com')).toBe(true);
    expect(secretHostsAllow([], 'anything.example.com')).toBe(true);
    expect(secretHostsAllow(['api.example.com'], 'api.example.com')).toBe(true);
    expect(secretHostsAllow(['api.example.com'], 'API.example.com')).toBe(true);
    expect(secretHostsAllow(['api.example.com'], 'evil.example.com')).toBe(false);
    expect(secretHostsAllow(['api.example.com'], 'api.example.com:8443')).toBe(false);
    expect(secretHostsAllow(['api.example.com:8443'], 'api.example.com:8443')).toBe(true);
  });

  it('safePluginFetch tells the resolver which host the secret would go to', async () => {
    const asked: Array<[string, string]> = [];
    const res = await safePluginFetch(
      'https://api.example.com:8443/pay',
      () => undefined,
      {
        lookup: async () => [{ address: '93.184.216.34' }],
        fetchFn: (async () => new Response('ok', { status: 200 })) as unknown as typeof fetch,
        resolveSecret: async (name: string, host: string) => {
          asked.push([name, host]);
          return 'sk_1';
        },
      },
      { method: 'POST', headers: { Authorization: 'Bearer {{secret:api-key}}' } }
    );
    expect(res.status).toBe(200);
    expect(asked).toEqual([['api-key', 'api.example.com:8443']]);
  });
});

describe('Audit 220: plugin storage, options and private files have totals, not only per-item caps', () => {
  let dir: string;
  let conn: DatabaseConnection;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-plugin-quota-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
  });
  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('data keys are bounded and printable', () => {
    for (const ok of ['cart', 'a.b:c-d_e', 'x'.repeat(128)]) expect(isValidPluginDataKey(ok), ok).toBe(true);
    for (const bad of ['', 'x'.repeat(129), 'has space', 'a\nb', 42, null]) expect(isValidPluginDataKey(bad)).toBe(false);
  });

  it('quota defaults come from the environment, with sane fallbacks', () => {
    expect(pluginStorageMaxBytes({})).toBe(10 * 1024 * 1024);
    expect(pluginStorageMaxBytes({ MAYO_PLUGIN_STORAGE_MAX_MB: '2' })).toBe(2 * 1024 * 1024);
    expect(pluginStorageMaxBytes({ MAYO_PLUGIN_STORAGE_MAX_MB: 'junk' })).toBe(10 * 1024 * 1024);
    expect(pluginFilesMaxBytes({})).toBe(100 * 1024 * 1024);
    expect(pluginFilesMaxBytes({ MAYO_PLUGIN_FILES_MAX_MB: '5' })).toBe(5 * 1024 * 1024);
  });

  it.skipIf(!onSqlite)('storage.set refuses past the total bytes or key count, but shrinking always works', async () => {
    const limits = { maxBytes: 40, maxKeys: 2 };
    await setPluginStorageValue(conn.db, 'shop', 'a', 'x'.repeat(20), limits);
    await setPluginStorageValue(conn.db, 'shop', 'b', 'y'.repeat(10), limits);
    // A third key is over the key count, and growing "a" is over the byte total.
    await expect(setPluginStorageValue(conn.db, 'shop', 'c', 'z', limits)).rejects.toThrow(/storage limit/);
    await expect(setPluginStorageValue(conn.db, 'shop', 'a', 'x'.repeat(35), limits)).rejects.toThrow(/storage limit/);
    // Another plugin has its own quota; shrinking an existing value is always allowed.
    await setPluginStorageValue(conn.db, 'other', 'c', 'z', limits);
    await setPluginStorageValue(conn.db, 'shop', 'a', 'small', limits);
    await expect(setPluginStorageValue(conn.db, 'shop', 'bad key', 'v', limits)).rejects.toThrow(/key/);
  });

  it.skipIf(!onSqlite)('storage.delete frees a key so a plugin at the key cap can store again', async () => {
    const limits = { maxBytes: 1024, maxKeys: 3 };
    await setPluginStorageValue(conn.db, 'shop', 'a', 1, limits);
    await setPluginStorageValue(conn.db, 'shop', 'b', 2, limits);
    await setPluginStorageValue(conn.db, 'shop', 'c', 3, limits);
    await expect(setPluginStorageValue(conn.db, 'shop', 'd', 4, limits)).rejects.toThrow(/storage limit/);
    expect(await deletePluginStorageValue(conn.db, 'shop', 'b')).toBe(true);
    expect(await deletePluginStorageValue(conn.db, 'shop', 'b')).toBe(false);
    await setPluginStorageValue(conn.db, 'shop', 'd', 4, limits);
    // Only the plugin's own prefixed row goes; another plugin's same key stays.
    await setPluginStorageValue(conn.db, 'other', 'a', 9, limits);
    expect(await deletePluginStorageValue(conn.db, 'shop', 'a')).toBe(true);
    await expect(deletePluginStorageValue(conn.db, 'shop', '')).rejects.toThrow(/key/);
    // A legacy key written before the key rule (with a space) can still be
    // deleted, so a plugin at the cap is never stuck with it.
    const { siteSettings } = schemaFor(conn.db);
    await execRun(
      conn.db.insert(siteSettings).values({ key: 'storage_shop_old key', value: '"x"', isPublic: false, updatedAt: new Date().toISOString() })
    );
    expect(await deletePluginStorageValue(conn.db, 'shop', 'old key')).toBe(true);
  });

  it.skipIf(!onSqlite)('options.set refuses an oversized value or a bad key', async () => {
    await setPluginOptionValue(conn.db, 'shop', 'title', 'Hello');
    await expect(setPluginOptionValue(conn.db, 'shop', 'blob', 'x'.repeat(256 * 1024 + 1))).rejects.toThrow(/option/);
    await expect(setPluginOptionValue(conn.db, 'shop', '', 'v')).rejects.toThrow(/key/);
    await expect(setPluginOptionValue(conn.db, 'shop', 'secret_x', 'v')).rejects.toThrow(/secret_/);
  });

  it('files.put refuses past the total bytes or file count; replacing counts once', () => {
    const limits = { maxTotalBytes: 10, maxFiles: 2 };
    putPluginFile('shop', 'a.txt', b64('12345'), dir, limits);
    putPluginFile('shop', 'b.txt', b64('12345'), dir, limits);
    expect(() => putPluginFile('shop', 'c.txt', b64('1'), dir, limits)).toThrow(/limit/);
    expect(() => putPluginFile('shop', 'a.txt', b64('123456'), dir, limits)).toThrow(/limit/);
    // Replacing with a smaller file frees room again.
    putPluginFile('shop', 'a.txt', b64('12'), dir, limits);
    putPluginFile('shop', 'b.txt', b64('12345678'), dir, limits);
    expect(listPluginFiles('shop', dir)).toEqual([
      { name: 'a.txt', size: 2 },
      { name: 'b.txt', size: 8 },
    ]);
  });
});
