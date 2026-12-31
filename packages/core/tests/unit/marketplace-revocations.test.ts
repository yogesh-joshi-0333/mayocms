import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { generateMarketplaceKeypair } from '../../src/server/services/marketplace/package-signing.js';
import { applyRevocations, findRevocation, revocationStatus, runRevocationCheck, signRevocationList, verifiedRevocationList, verifiedRevocations } from '../../src/server/services/marketplace/revocations.js';
import { onSqlite } from '../helpers/dialect.js';

const URL_ = 'https://catalog.example/c.json';
const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const pair = generateMarketplaceKeypair('rev-key');

function doc(revocations: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) {
  const list = { issuedAt: '2026-12-25T00:00:00Z', revocations };
  return { items: [], revocations, revocationsIssuedAt: list.issuedAt, revocationsKeyId: 'rev-key', revocationsSignature: signRevocationList(list, pair.privateKeyPem), ...over };
}

beforeEach(() => {
  process.env.MAYO_MARKETPLACE_KEYS = `rev-key:${pair.publicKey}`;
  loadEnvConfig(true);
});
afterEach(() => {
  delete process.env.MAYO_MARKETPLACE_KEYS;
  loadEnvConfig(true);
});

describe('signed revocation list', () => {
  it('accepts a correctly signed list', () => {
    expect(verifiedRevocations(doc([{ slug: 'bad-plugin', versions: ['1.0.0'] }]), URL_)).toHaveLength(1);
  });
  it('ignores a tampered, unsigned or untrusted list', () => {
    const d = doc([{ slug: 'bad-plugin' }]);
    expect(verifiedRevocations({ ...d, revocations: [{ slug: 'other' }] }, URL_)).toEqual([]);
    expect(verifiedRevocations({ ...d, revocationsSignature: undefined }, URL_)).toEqual([]);
    expect(verifiedRevocations({ ...d, revocationsKeyId: 'unknown' }, URL_)).toEqual([]);
  });
});

describe.skipIf(!onSqlite)('applying revocations', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mayo-revoke-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup() {
    const conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    const raw = requireSqlite(conn);
    raw.prepare("INSERT INTO plugins (slug, name, version, is_active) VALUES ('bad-plugin','Bad','1.2.0',1),('good-plugin','Good','1.0.0',1),('old-bad','Old','1.0.0',1)").run();
    return { conn, raw };
  }

  it('deactivates matching installed plugins, leaves others and adds a notice', async () => {
    const { conn, raw } = setup();
    const done = await applyRevocations(conn.db, [
      { slug: 'bad-plugin', kind: 'plugin', versions: [], reason: 'Malware' },
      { slug: 'old-bad', kind: 'plugin', versions: ['0.9.0'], reason: 'x' },
    ]);
    expect(done).toEqual(['bad-plugin']);
    const active = (raw.prepare('SELECT slug FROM plugins WHERE is_active = 1 ORDER BY slug').all() as Array<{ slug: string }>).map((r) => r.slug);
    expect(active).toEqual(['good-plugin', 'old-bad']);
    const notices = JSON.parse((raw.prepare("SELECT value FROM site_settings WHERE key='plugin_notices'").get() as { value: string }).value);
    expect(notices[0].message).toContain('Malware');
    conn.close();
  });

  it('runRevocationCheck fetches the catalogue and applies only a verified list', async () => {
    const { conn } = setup();
    const good = doc([{ slug: 'bad-plugin' }]);
    const fetchOk = (async () => new Response(JSON.stringify(good), { status: 200 })) as typeof fetch;
    expect(await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchOk })).toEqual(['bad-plugin']);
    const forged = doc([{ slug: 'good-plugin' }], { revocationsSignature: 'AAAA' });
    const fetchBad = (async () => new Response(JSON.stringify(forged), { status: 200 })) as typeof fetch;
    expect(await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchBad })).toEqual([]);
    const fetchDown = (async () => { throw new Error('offline'); }) as typeof fetch;
    expect(await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchDown })).toEqual([]);
    conn.close();
  });

  it('remembers a revocation, so the plugin cannot be switched on again (PLUGIN-014)', async () => {
    const { conn } = setup();
    await applyRevocations(conn.db, [
      { slug: 'bad-plugin', kind: 'plugin', versions: [], reason: 'Malware' },
      { slug: 'old-bad', kind: 'plugin', versions: ['0.9.0'], reason: 'x' },
    ]);
    expect((await findRevocation(conn.db, 'bad-plugin', '1.2.0'))?.reason).toBe('Malware');
    expect((await findRevocation(conn.db, 'bad-plugin', '9.9.9'))?.reason).toBe('Malware');
    expect(await findRevocation(conn.db, 'old-bad', '1.0.0')).toBeNull();
    expect(await findRevocation(conn.db, 'old-bad', '0.9.0')).not.toBeNull();
    expect(await findRevocation(conn.db, 'good-plugin', '1.0.0')).toBeNull();
    conn.close();
  });
  it('ignores an older signed list sent again, so a withdrawal cannot be undone (PLUGIN-014)', async () => {
    const { conn } = setup();
    const newer = doc([{ slug: 'bad-plugin', reason: 'Malware' }]);
    const fetchNewer = (async () => new Response(JSON.stringify(newer), { status: 200 })) as typeof fetch;
    expect(await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchNewer })).toEqual(['bad-plugin']);
    // An older list (signed, valid) that does not mention bad-plugin but revokes another plugin.
    const olderList = { issuedAt: '2026-12-20T00:00:00Z', revocations: [{ slug: 'good-plugin' }] };
    const older = { items: [], revocations: olderList.revocations, revocationsIssuedAt: olderList.issuedAt, revocationsKeyId: 'rev-key', revocationsSignature: signRevocationList(olderList, pair.privateKeyPem) };
    const fetchOlder = (async () => new Response(JSON.stringify(older), { status: 200 })) as typeof fetch;
    expect(await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchOlder })).toEqual([]);
    expect((await findRevocation(conn.db, 'bad-plugin', '1.2.0'))?.reason).toBe('Malware');
    expect(await findRevocation(conn.db, 'good-plugin', '1.0.0')).toBeNull();
    conn.close();
  });
  it('a withdrawn theme is remembered and switched off when it is the live theme (PLUGIN-014)', async () => {
    const { conn, raw } = setup();
    raw.prepare("INSERT INTO site_settings (key, value, is_public) VALUES ('active_theme','bad-theme',1)").run();
    const done = await applyRevocations(conn.db, [{ slug: 'bad-theme', kind: 'theme', versions: [], reason: 'Malware' }]);
    expect(done).toEqual([]); // no plugin was switched off
    expect((await findRevocation(conn.db, 'bad-theme', '1.0.0', 'theme'))?.reason).toBe('Malware');
    expect(await findRevocation(conn.db, 'bad-theme', '1.0.0')).toBeNull(); // not a plugin
    const row = raw.prepare("SELECT value FROM site_settings WHERE key='active_theme'").get() as { value: string };
    expect(row.value).toBe('default');
    conn.close();
  });
  it('a newer empty signed list lifts every withdrawal; an unsigned empty list does not', async () => {
    const { conn } = setup();
    await applyRevocations(conn.db, [{ slug: 'bad-plugin', kind: 'plugin', versions: [], reason: 'Malware' }], '2026-12-25T00:00:00Z');
    expect(await findRevocation(conn.db, 'bad-plugin', '1.2.0')).not.toBeNull();
    const emptyList = { issuedAt: '2026-12-27T00:00:00Z', revocations: [] as Array<Record<string, unknown>> };
    const emptyDoc = { items: [], revocations: [], revocationsIssuedAt: emptyList.issuedAt, revocationsKeyId: 'rev-key', revocationsSignature: signRevocationList(emptyList, pair.privateKeyPem) };
    expect(verifiedRevocationList(emptyDoc, URL_)).toEqual({ revocations: [], issuedAt: emptyList.issuedAt });
    expect(verifiedRevocationList({ ...emptyDoc, revocationsSignature: undefined }, URL_)).toBeNull();
    const fetchEmpty = (async () => new Response(JSON.stringify(emptyDoc), { status: 200 })) as typeof fetch;
    await runRevocationCheck(conn.db, { registryUrl: URL_, fetchFn: fetchEmpty });
    expect(await findRevocation(conn.db, 'bad-plugin', '1.2.0')).toBeNull();
    const status = await revocationStatus(conn.db, new Date('2026-12-29T00:00:00Z'));
    expect(status).toMatchObject({ count: 0, issuedAt: emptyList.issuedAt, ageDays: 2, stale: false });
    expect((await revocationStatus(conn.db, new Date('2027-02-01T00:00:00Z'))).stale).toBe(true);
    conn.close();
  });
  it('installing a withdrawn package is refused before any download', async () => {
    const { conn } = setup();
    const { installOrUpdateFromMarketplace } = await import('../../src/server/services/marketplace/marketplace-service.js');
    const list = { issuedAt: '2026-12-26T00:00:00Z', revocations: [{ slug: 'bad-plugin', versions: ['1.2.0'], reason: 'Malware' }] };
    const catalog = {
      items: [{ slug: 'bad-plugin', kind: 'plugin', name: 'Bad', version: '1.2.0', downloadUrl: 'https://example.test/bad.zip' }],
      revocations: list.revocations, revocationsIssuedAt: list.issuedAt, revocationsKeyId: 'rev-key',
      revocationsSignature: signRevocationList(list, pair.privateKeyPem),
    };
    let downloads = 0;
    const fetchFn = (async (url: unknown) => {
      if (String(url).includes('catalog')) return new Response(JSON.stringify(catalog), { status: 200 });
      downloads++;
      return new Response('zip', { status: 200 });
    }) as unknown as typeof fetch;
    await expect(
      installOrUpdateFromMarketplace(conn.db, 'bad-plugin', 'plugin', dir, { registryUrl: 'https://catalog.example/catalog.json', fetchFn }),
    ).rejects.toMatchObject({ code: 'PACKAGE_REVOKED' });
    expect(downloads).toBe(0);
    conn.close();
  });
  it('a theme entry does not switch off a plugin with the same slug', async () => {
    const { conn, raw } = setup();
    await applyRevocations(conn.db, [{ slug: 'good-plugin', kind: 'theme', versions: [], reason: 'x' }]);
    const row = raw.prepare("SELECT is_active FROM plugins WHERE slug='good-plugin'").get() as { is_active: number };
    expect(row.is_active).toBe(1);
    conn.close();
  });
});
