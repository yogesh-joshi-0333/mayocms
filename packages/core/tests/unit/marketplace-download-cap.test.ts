import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';

// A package download is read only up to the size limit: a store that sends more (or lies about the length)
// must not fill the memory of the site. A registry on this computer skips the public-host DNS check.
const registryUrl = 'http://127.0.0.1:9/catalog.json';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function run(makeDownload: (state: { pulled: number }) => Response) {
  const base = mkdtempSync(join(tmpdir(), 'mayo-cap-'));
  dirs.push(base);
  const state = { pulled: 0 };
  const fetchFn = (async (url: unknown) => {
    if (String(url) === registryUrl) {
      return new Response(JSON.stringify({ items: [{ slug: 'mayo-seo', kind: 'plugin', name: 'SEO', version: '1.0.0', downloadUrl: 'https://example.test/seo.zip' }] }), { status: 200 });
    }
    return makeDownload(state);
  }) as unknown as typeof fetch;
  return { state, result: installOrUpdateFromMarketplace({} as never, 'mayo-seo', 'plugin', base, { registryUrl, fetchFn }).catch((e: unknown) => e) };
}

const MB = 1024 * 1024;

describe('marketplace download size limit', () => {
  it('refuses a declared length over the limit without reading the body', async () => {
    const { state, result } = run((s) => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          // finite (60 MB), so that the test ends also without the limit
          if (s.pulled >= 60 * MB) return controller.close();
          s.pulled += MB;
          controller.enqueue(new Uint8Array(MB));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-length': String(500 * MB) } });
    });
    expect(await result).toMatchObject({ code: 'PACKAGE_TOO_LARGE' });
    expect(state.pulled).toBeLessThan(5 * MB);
  });

  it('stops reading a body that is longer than the limit when no length is declared', async () => {
    const { state, result } = run((s) => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          // finite (60 MB), so that the test ends also without the limit
          if (s.pulled >= 60 * MB) return controller.close();
          s.pulled += MB;
          controller.enqueue(new Uint8Array(MB));
        },
      });
      return new Response(body, { status: 200 });
    });
    expect(await result).toMatchObject({ code: 'PACKAGE_TOO_LARGE' });
    expect(state.pulled).toBeLessThan(40 * MB);
  });
});
