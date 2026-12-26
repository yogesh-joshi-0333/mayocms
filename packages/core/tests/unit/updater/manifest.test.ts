import { describe, expect, it } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { generateMarketplaceKeypair, parseMarketplaceKeys } from '../../../src/server/services/marketplace/package-signing.js';
import {
  UpdateError,
  canonicalManifest,
  checkManifestForInstall,
  fetchReleaseManifest,
  parseReleaseManifest,
  type ReleaseManifest,
} from '../../../src/server/services/system/updater/manifest.js';

const pair = generateMarketplaceKeypair('test-key');
const keys = parseMarketplaceKeys(`${pair.keyId}:${pair.publicKey}`);
const INTEGRITY = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;

function signed(over: Partial<Omit<ReleaseManifest, 'signature'>> = {}, privateKeyPem = pair.privateKeyPem): ReleaseManifest {
  const body = {
    version: '0.2.0',
    publishedAt: '2026-12-20T00:00:00.000Z',
    notes: 'Fixes.',
    minNode: '22.0.0',
    integrity: INTEGRITY,
    migrations: false,
    keyId: pair.keyId,
    ...over,
  };
  const signature = sign(null, canonicalManifest(body), createPrivateKey(privateKeyPem)).toString('base64');
  return { ...body, signature };
}
const ctx = { current: '0.1.0', nodeVersion: '26.13.0', keys };
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof UpdateError ? e.code : `other:${String(e)}`;
  }
  return 'none';
};

describe('release manifest', () => {
  it('accepts a genuine newer release', () => {
    expect(checkManifestForInstall(parseReleaseManifest(signed()), ctx).version).toBe('0.2.0');
  });

  it('rejects a tampered manifest (the integrity was swapped)', () => {
    const m = signed();
    const evil = { ...m, integrity: `sha512-${Buffer.alloc(64, 9).toString('base64')}` };
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(evil), ctx))).toBe('BAD_SIGNATURE');
  });

  it('rejects a manifest signed by an unknown key', () => {
    const other = generateMarketplaceKeypair('other');
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(signed({}, other.privateKeyPem)), ctx))).toBe('BAD_SIGNATURE');
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(signed({ keyId: 'nobody' })), ctx))).toBe('BAD_SIGNATURE');
  });

  it('refuses the current version and older ones (no downgrade by replaying an old signed manifest)', () => {
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(signed({ version: '0.1.0' })), ctx))).toBe('NOT_NEWER');
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(signed({ version: '0.0.9' })), ctx))).toBe('NOT_NEWER');
  });

  it('refuses a release that needs a newer Node.js', () => {
    expect(codeOf(() => checkManifestForInstall(parseReleaseManifest(signed({ minNode: '30.0.0' })), ctx))).toBe('NODE_TOO_OLD');
  });

  it('refuses malformed fields before anything else', () => {
    for (const bad of [
      { version: '0.2.0; rm -rf /' },
      { version: '0.2.0-beta' },
      { version: '../../x' },
      { version: '1.2' },
      { integrity: 'md5-abc' },
      { notes: 'x'.repeat(20_001) },
      { minNode: 'latest' },
    ]) {
      expect(codeOf(() => parseReleaseManifest({ ...signed(), ...bad }))).toBe('BAD_MANIFEST');
    }
    expect(codeOf(() => parseReleaseManifest('nope'))).toBe('BAD_MANIFEST');
    expect(codeOf(() => parseReleaseManifest({ ...signed(), extra: 1 }))).toBe('BAD_MANIFEST');
  });
});

describe('fetching the manifest', () => {
  const ok = (body: unknown, init: Partial<Response> = {}) =>
    (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, ...init })) as unknown as typeof fetch;

  it('returns the parsed manifest', async () => {
    const m = await fetchReleaseManifest('https://example.test/latest.json', { fetchFn: ok(signed()) });
    expect(m.version).toBe('0.2.0');
  });

  it('only talks HTTPS (HTTP is allowed for localhost in development only)', async () => {
    await expect(fetchReleaseManifest('http://example.test/x', { fetchFn: ok(signed()) })).rejects.toMatchObject({ code: 'UNREACHABLE' });
    await expect(fetchReleaseManifest('http://127.0.0.1:1/x', { fetchFn: ok(signed()), allowLocalHttp: true })).resolves.toBeTruthy();
  });

  it('turns network failures, bad status and huge bodies into clean errors', async () => {
    const boom = (async () => {
      throw new Error('ECONNRESET');
    }) as unknown as typeof fetch;
    await expect(fetchReleaseManifest('https://example.test/x', { fetchFn: boom })).rejects.toMatchObject({ code: 'UNREACHABLE' });
    await expect(fetchReleaseManifest('https://example.test/x', { fetchFn: ok('x', { status: 503 }) })).rejects.toMatchObject({ code: 'UNREACHABLE' });
    await expect(fetchReleaseManifest('https://example.test/x', { fetchFn: ok('x'.repeat(200_000)) })).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
    await expect(fetchReleaseManifest('https://example.test/x', { fetchFn: ok('<html>') })).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
  });

  it('stops reading an endless answer at the size limit', async () => {
    let chunksRead = 0;
    const endless = (async () => new Response(new ReadableStream({
      pull(controller) { chunksRead += 1; controller.enqueue(new Uint8Array(16_384)); },
    }))) as unknown as typeof fetch;
    await expect(fetchReleaseManifest('https://example.test/x', { fetchFn: endless })).rejects.toMatchObject({ code: 'BAD_MANIFEST' });
    expect(chunksRead).toBeLessThan(20);
  });
});
