import { describe, expect, it } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { generateMarketplaceKeypair } from '../../../src/server/services/marketplace/package-signing.js';
import { canonicalManifest } from '../../../src/server/services/system/updater/manifest.js';
import { checkForRelease, DEFAULT_UPDATE_URL, updateSource } from '../../../src/server/services/system/updater/service.js';

const pair = generateMarketplaceKeypair('mirror-key');
const body = (version: string) => ({
  version, publishedAt: '2026-12-20T00:00:00.000Z', notes: 'n', minNode: '22.0.0', integrity: `sha512-${Buffer.alloc(64, 5).toString('base64')}`, migrations: false, keyId: pair.keyId,
});
const manifestFor = (version: string) => ({ ...body(version), signature: sign(null, canonicalManifest(body(version)), createPrivateKey(pair.privateKeyPem)).toString('base64') });
const serve = (m: unknown) => (async () => new Response(JSON.stringify(m), { status: 200 })) as unknown as typeof fetch;
const env = { MAYO_UPDATE_URL: 'http://127.0.0.1:9/latest.json', MAYO_MARKETPLACE_KEYS: `${pair.keyId}:${pair.publicKey}`, NODE_ENV: 'test' } as NodeJS.ProcessEnv;

describe('checkForRelease', () => {
  it('reports an available release', async () => {
    const r = await checkForRelease({ currentVersion: '0.1.0', env, fetchFn: serve(manifestFor('0.2.0')) });
    expect(r).toMatchObject({ status: 'available', manifest: { version: '0.2.0' } });
  });

  it('reports up to date for the same or an older release', async () => {
    expect((await checkForRelease({ currentVersion: '0.2.0', env, fetchFn: serve(manifestFor('0.2.0')) })).status).toBe('up-to-date');
    expect((await checkForRelease({ currentVersion: '0.3.0', env, fetchFn: serve(manifestFor('0.2.0')) })).status).toBe('up-to-date');
  });

  it('does not trust a mirror whose key was not configured', async () => {
    await expect(
      checkForRelease({ currentVersion: '0.1.0', env: { ...env, MAYO_MARKETPLACE_KEYS: '' }, fetchFn: serve(manifestFor('0.2.0')) }),
    ).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
  });
});

describe('updateSource', () => {
  it('uses the official address and the built-in key by default', () => {
    const s = updateSource({} as NodeJS.ProcessEnv);
    expect(s.url).toBe(DEFAULT_UPDATE_URL);
    expect(s.keys.has('mayo-2026')).toBe(true);
    expect(s.allowLocalHttp).toBe(false);
  });

  it('does not add the official key to a custom address, and never allows plain http in production', () => {
    const s = updateSource({ MAYO_UPDATE_URL: 'https://mirror.example/x.json', NODE_ENV: 'production' } as NodeJS.ProcessEnv);
    expect(s.keys.size).toBe(0);
    expect(s.allowLocalHttp).toBe(false);
  });
});
