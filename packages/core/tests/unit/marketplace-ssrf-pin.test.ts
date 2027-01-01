import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';

// F-01: the download must resolve the host once and pin the connection to that vetted public IP.
// A host that resolves to a private/internal address is refused (no SSRF via DNS rebinding), and
// the licence key never travels to it. `lookup` forces the real (pinned) path while the catalogue
// is still served offline by fetchFn.
const registryUrl = 'https://store.example/catalog.json';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function run(resolvedIp: string) {
  const base = mkdtempSync(join(tmpdir(), 'mayo-ssrf-'));
  dirs.push(base);
  const fetchFn = (async (url: unknown) => {
    if (String(url) === registryUrl) {
      return new Response(JSON.stringify({ items: [{ slug: 'mayo-seo', kind: 'plugin', name: 'SEO', version: '1.0.0', downloadUrl: 'https://dl.example/seo.zip' }] }), { status: 200 });
    }
    throw new Error('download must not use fetch on the pinned path');
  }) as unknown as typeof fetch;
  const lookup = async () => [{ address: resolvedIp, family: resolvedIp.includes(':') ? 6 : 4 }];
  return installOrUpdateFromMarketplace({} as never, 'mayo-seo', 'plugin', base, { registryUrl, fetchFn, lookup, licenceKey: 'LICENCE-123' }).catch((e: unknown) => e);
}

describe('marketplace download SSRF pinning (F-01)', () => {
  it('refuses a download host that resolves to a private address', async () => {
    const err = await run('10.0.0.5');
    expect(err).toMatchObject({ code: 'UNSAFE_DOWNLOAD_URL' });
  });
  it('refuses a download host that resolves to loopback', async () => {
    const err = await run('127.0.0.1');
    expect(err).toMatchObject({ code: 'UNSAFE_DOWNLOAD_URL' });
  });
});
