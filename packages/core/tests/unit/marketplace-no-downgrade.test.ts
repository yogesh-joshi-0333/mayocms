import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';

// Security follow-up F16 (remainder): an older, still validly signed release must not replace a newer installed one
// unless the admin asks for it explicitly.
// A registry on this computer skips the public-host DNS check, so the test stays offline.
const registryUrl = 'http://127.0.0.1:9/catalog.json';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function siteWith(kind: 'plugin' | 'theme', version: string): string {
  const base = mkdtempSync(join(tmpdir(), 'mayo-downgrade-'));
  dirs.push(base);
  const dir = join(base, kind === 'plugin' ? 'plugins' : 'themes', 'mayo-seo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${kind}.json`), JSON.stringify({ slug: 'mayo-seo', version }));
  return base;
}

function catalog(kind: 'plugin' | 'theme', version: string) {
  const downloads: string[] = [];
  const fetchFn = (async (url: unknown) => {
    if (String(url) === registryUrl) {
      return new Response(JSON.stringify({ items: [{ slug: 'mayo-seo', kind, name: 'SEO', version, downloadUrl: 'https://example.test/seo.zip' }] }), {
        status: 200,
      });
    }
    downloads.push(String(url));
    return new Response('nope', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, downloads };
}

describe('marketplace refuses downgrades', () => {
  for (const kind of ['plugin', 'theme'] as const) {
    it(`refuses an older ${kind} over a newer installed one, before downloading it`, async () => {
      const { fetchFn, downloads } = catalog(kind, '1.0.0');
      const err = await installOrUpdateFromMarketplace({} as never, 'mayo-seo', kind, siteWith(kind, '2.0.0'), { registryUrl, fetchFn }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: 'DOWNGRADE_REFUSED', httpStatus: 409 });
      expect(downloads).toEqual([]);
    });
  }

  it('goes on to the download for a newer version, the same version, or an explicit downgrade', async () => {
    for (const [installed, offered, allowDowngrade] of [
      ['1.0.0', '2.0.0', false],
      ['2.0.0', '2.0.0', false],
      ['2.0.0', '1.0.0', true],
    ] as const) {
      const { fetchFn, downloads } = catalog('plugin', offered);
      const err = await installOrUpdateFromMarketplace({} as never, 'mayo-seo', 'plugin', siteWith('plugin', installed), { registryUrl, fetchFn, allowDowngrade }).catch(
        (e: unknown) => e
      );
      expect(err).toMatchObject({ code: 'DOWNLOAD_FAILED' });
      expect(downloads).toEqual(['https://example.test/seo.zip']);
    }
  });
});
