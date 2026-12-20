/**
 * @module services/marketplace/package-signing.ts
 * @description Ed25519 marketplace package signatures (node:crypto only).
 * A signature is Ed25519 over the raw package ZIP bytes, base64-encoded.
 * Trusted publisher keys: `MAYO_MARKETPLACE_KEYS` = comma-separated `keyId:base64` entries,
 * where base64 is the 32-byte raw Ed25519 public key or its SPKI DER encoding.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';

/** Mayo's official marketplace catalog (the default MARKETPLACE_URL). */
export const OFFICIAL_MARKETPLACE_URL = 'https://mayo.devyogesh.com/api/marketplace/catalog.json';

/**
 * Publisher keys shipped with Mayo. They apply to the official catalog only: every package from
 * OFFICIAL_MARKETPLACE_URL must be signed by one of them (themes are reviewed, then signed with the
 * private key, which is never in the repo). A custom MARKETPLACE_URL uses MAYO_MARKETPLACE_KEYS only.
 */
export const BUILT_IN_MARKETPLACE_KEYS: Readonly<Record<string, string>> = {
  'mayo-2026': 'P21n3ydpx90+8mJRCtSJKNLiq4NCynEiejuxYO6ge1s=',
};

export function isOfficialMarketplace(registryUrl: string): boolean {
  try {
    const a = new URL(registryUrl);
    const b = new URL(OFFICIAL_MARKETPLACE_URL);
    return a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

function ed25519PublicKey(base64: string): KeyObject {
  const der = Buffer.from(base64, 'base64');
  const key =
    der.length === 32
      ? createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: der.toString('base64url') }, format: 'jwk' })
      : createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
  return key;
}

/** Parses `keyId:base64,...`. Throws an Error naming the bad entry. */
export function parseMarketplaceKeys(raw: string): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  for (const entry of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const idx = entry.indexOf(':');
    const keyId = entry.slice(0, idx);
    if (idx < 1 || !KEY_ID.test(keyId)) throw new Error(`"${entry}" must look like keyId:base64PublicKey`);
    if (keys.has(keyId)) throw new Error(`duplicate key id "${keyId}"`);
    try {
      keys.set(keyId, ed25519PublicKey(entry.slice(idx + 1)));
    } catch {
      throw new Error(`key "${keyId}" is not a valid Ed25519 public key`);
    }
  }
  return keys;
}

export function getTrustedMarketplaceKeys(configured: string, registryUrl: string = OFFICIAL_MARKETPLACE_URL): Map<string, KeyObject> {
  const keys = parseMarketplaceKeys(configured);
  if (!isOfficialMarketplace(registryUrl)) return keys;
  for (const [keyId, b64] of Object.entries(BUILT_IN_MARKETPLACE_KEYS)) {
    if (!keys.has(keyId)) keys.set(keyId, ed25519PublicKey(b64));
  }
  return keys;
}

export function verifyPackageSignature(pkg: Buffer, signatureBase64: string, key: KeyObject): boolean {
  const sig = Buffer.from(signatureBase64, 'base64');
  return sig.length === 64 && verify(null, pkg, key, sig);
}

export function generateMarketplaceKeypair(keyId?: string): { keyId: string; publicKey: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  return {
    keyId: keyId ?? `key-${createHash('sha256').update(raw).digest('hex').slice(0, 8)}`,
    publicKey: raw.toString('base64'),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

export function signMarketplacePackage(pkg: Buffer, privateKeyPem: string): { sha256: string; signature: string } {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The private key must be an Ed25519 key (use marketplace:keygen).');
  const signature = sign(null, pkg, key).toString('base64');
  return { sha256: createHash('sha256').update(pkg).digest('hex'), signature };
}

/**
 * The bytes a catalogue entry's own signature covers: every field except the signatures, with keys sorted, so the
 * same entry always gives the same bytes. This protects what the package signature does not: price, buy link,
 * name, description, permissions and the download address.
 */
export function catalogEntryBytes(entry: Record<string, unknown>): Buffer {
  const sortKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, sortKeys(v)]),
      );
    }
    return value;
  };
  const { signature: _signature, metaSignature: _metaSignature, ...rest } = entry;
  return Buffer.from(JSON.stringify(sortKeys(rest)), 'utf8');
}

export function signCatalogEntry(entry: Record<string, unknown>, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The private key must be an Ed25519 key (use marketplace:keygen).');
  return sign(null, catalogEntryBytes(entry), key).toString('base64');
}

export function verifyCatalogEntry(entry: Record<string, unknown>, signatureBase64: string, key: KeyObject): boolean {
  const sig = Buffer.from(signatureBase64, 'base64');
  return sig.length === 64 && verify(null, catalogEntryBytes(entry), key, sig);
}
