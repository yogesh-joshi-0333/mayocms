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
    return a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname && !a.username && !a.password && !a.hash;
  } catch {
    return false;
  }
}

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** Strict padded base64: Node's decoder silently skips bad characters and missing padding, so check the round trip. */
function strictBase64(value: unknown, maxLength: number): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.toString('base64') === value ? bytes : null;
}

function ed25519PublicKey(base64: string): KeyObject {
  const der = strictBase64(base64, 128);
  if (!der) throw new Error('not strict base64');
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
    // Never echo the whole entry back: it can carry control characters into a log or an error page.
    if (idx < 1 || !KEY_ID.test(keyId)) throw new Error('A marketplace key must look like keyId:base64PublicKey.');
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
  const sig = strictBase64(signatureBase64, 88);
  if (!sig || sig.length !== 64 || !Buffer.isBuffer(pkg)) return false;
  try {
    return verify(null, pkg, key, sig);
  } catch {
    return false;
  }
}

export function generateMarketplaceKeypair(keyId?: string): { keyId: string; publicKey: string; privateKeyPem: string } {
  if (keyId !== undefined && !KEY_ID.test(keyId)) throw new Error('The key id needs 1-64 letters, digits, dots, dashes or underscores.');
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
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('A catalogue entry must be a plain JSON object.');
  // Plain JSON only: JSON.stringify would turn NaN into null, a Date into its text, and a function
  // into nothing, so two different entries could share one signature. Depth is capped so a damaged
  // catalogue cannot overflow the stack here.
  const sortKeys = (value: unknown, depth: number): unknown => {
    if (depth > 32) throw new Error('A catalogue entry is nested too deeply to sign.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('A catalogue entry must be plain JSON: a number is not finite.');
      return value;
    }
    if (Array.isArray(value)) return value.map((v) => sortKeys(v, depth + 1));
    if (value && typeof value === 'object') {
      const proto = Object.getPrototypeOf(value) as unknown;
      if (proto !== Object.prototype && proto !== null) throw new Error('A catalogue entry must be plain JSON.');
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, sortKeys(v, depth + 1)]),
      );
    }
    throw new Error('A catalogue entry must be plain JSON.');
  };
  const { signature: _signature, metaSignature: _metaSignature, ...rest } = entry;
  return Buffer.from(JSON.stringify(sortKeys(rest, 0)), 'utf8');
}

export function signCatalogEntry(entry: Record<string, unknown>, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The private key must be an Ed25519 key (use marketplace:keygen).');
  return sign(null, catalogEntryBytes(entry), key).toString('base64');
}

export function verifyCatalogEntry(entry: Record<string, unknown>, signatureBase64: string, key: KeyObject): boolean {
  const sig = strictBase64(signatureBase64, 88);
  if (!sig || sig.length !== 64) return false;
  try {
    return verify(null, catalogEntryBytes(entry), key, sig);
  } catch {
    return false; // a damaged entry is a failed signature, never a crash
  }
}
