// Test-only software authenticator: builds real WebAuthn registration and assertion payloads.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

type Cbor = number | string | Buffer | Cbor[] | Map<Cbor, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

export function encodeCbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8');
    return Buffer.concat([head(3, b.length), b]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(encodeCbor)]);
  const parts: Buffer[] = [head(5, v.size)];
  for (const [k, val] of v) parts.push(encodeCbor(k), encodeCbor(val));
  return Buffer.concat(parts);
}

export type KeyKind = 'es256' | 'rs256' | 'ed25519';

export interface SoftAuthenticator {
  credentialId: Buffer;
  privateKey: KeyObject;
  kind: KeyKind;
  cose: Map<Cbor, Cbor>;
}

export function createAuthenticator(kind: KeyKind = 'es256'): SoftAuthenticator {
  const credentialId = randomBytes(32);
  if (kind === 'es256') {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]);
    return { credentialId, privateKey, kind, cose };
  }
  if (kind === 'rs256') {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = new Map<Cbor, Cbor>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, 'base64url')], [-2, Buffer.from(jwk.e!, 'base64url')]]);
    return { credentialId, privateKey, kind, cose };
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = new Map<Cbor, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x!, 'base64url')]]);
  return { credentialId, privateKey, kind, cose };
}

export function registrationPayload(
  auth: SoftAuthenticator,
  opts: { challenge: string; origin: string; rpId: string; type?: string; flags?: number; fmt?: string; counter?: number }
): { clientDataJSON: string; attestationObject: string } {
  const clientData = Buffer.from(JSON.stringify({ type: opts.type ?? 'webauthn.create', challenge: opts.challenge, origin: opts.origin }));
  const fixed = Buffer.alloc(37);
  createHash('sha256').update(opts.rpId).digest().copy(fixed, 0);
  fixed[32] = opts.flags ?? 0x45; // UP | UV | AT
  fixed.writeUInt32BE(opts.counter ?? 0, 33);
  const idLen = Buffer.alloc(2);
  idLen.writeUInt16BE(auth.credentialId.length);
  const authData = Buffer.concat([fixed, Buffer.alloc(16), idLen, auth.credentialId, encodeCbor(auth.cose)]);
  const attestationObject = encodeCbor(new Map<Cbor, Cbor>([['fmt', opts.fmt ?? 'none'], ['attStmt', new Map()], ['authData', authData]]));
  return { clientDataJSON: clientData.toString('base64url'), attestationObject: attestationObject.toString('base64url') };
}

export function assertionPayload(
  auth: SoftAuthenticator,
  opts: { challenge: string; origin: string; rpId: string; flags?: number; counter: number }
): { credentialId: string; clientDataJSON: string; authenticatorData: string; signature: string } {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: opts.challenge, origin: opts.origin }));
  const authData = Buffer.alloc(37);
  createHash('sha256').update(opts.rpId).digest().copy(authData, 0);
  authData[32] = opts.flags ?? 0x05;
  authData.writeUInt32BE(opts.counter, 33);
  const signed = Buffer.concat([authData, createHash('sha256').update(clientData).digest()]);
  const signature = sign(auth.kind === 'ed25519' ? null : 'sha256', signed, auth.privateKey);
  return {
    credentialId: auth.credentialId.toString('base64url'),
    clientDataJSON: clientData.toString('base64url'),
    authenticatorData: authData.toString('base64url'),
    signature: signature.toString('base64url'),
  };
}
