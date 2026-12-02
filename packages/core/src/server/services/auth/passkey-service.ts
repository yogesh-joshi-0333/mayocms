/**
 * @module services/auth/passkey-service.ts
 * @description WebAuthn / Passkey registration & assertion verification using Node's built-in `node:crypto`.
 */

import { createHash, createPublicKey, randomBytes, randomUUID, verify, type JsonWebKey } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { passkeys, roles, rolePermissions, sessions, users } from '../../db/schema.js';
import { AuthError, getSessionTtlMs, hashSessionToken, type UserSession } from './auth-service.js';
import { getEnvConfig } from '../../config/env.js';
import { CborError, decodeCbor, decodeCborItem, type CborValue } from './cbor.js';

interface ChallengeEntry {
  challenge: string;
  userId?: string;
  expiresAt: number;
}

const challenges = new Map<string, ChallengeEntry>();
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_PENDING_CHALLENGES = 10_000;

function pruneExpiredChallenges(now: number = Date.now()): void {
  for (const [key, entry] of challenges) {
    if (entry.expiresAt < now) challenges.delete(key);
  }
}

/** Test helper: number of challenges currently held in memory. */
export function pendingChallengeCount(): number {
  return challenges.size;
}

export function getPasskeyUserVerification(): 'required' | 'preferred' | 'discouraged' {
  const mode = (process.env.PASSKEY_USER_VERIFICATION ?? 'required').toLowerCase();
  if (mode === 'preferred' || mode === 'discouraged') return mode;
  return 'required';
}

export function isPasskeyUserVerificationRequired(): boolean {
  return getPasskeyUserVerification() === 'required';
}

/**
 * Relying-party settings come from server config, never from the request Host header
 * (a direct request can set any Host, which would defeat the origin check).
 * PASSKEY_ORIGINS: comma-separated allowed origins (default: SITE_URL's origin).
 * PASSKEY_RP_ID: relying-party id (default: hostname of the first allowed origin).
 */
export function getPasskeyRelyingParty(): { origins: string[]; rpId: string } {
  const raw = process.env.PASSKEY_ORIGINS?.trim() || process.env.SITE_URL?.trim() || getEnvConfig().SITE_URL;
  const origins = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new URL(s).origin);
  const rpId = process.env.PASSKEY_RP_ID?.trim() || new URL(origins[0] ?? 'http://localhost').hostname;
  return { origins, rpId };
}

export function createPasskeyChallenge(userId?: string): string {
  if (challenges.size >= MAX_PENDING_CHALLENGES) {
    pruneExpiredChallenges();
    if (challenges.size >= MAX_PENDING_CHALLENGES) {
      throw new AuthError('TOO_MANY_CHALLENGES', 'Too many pending passkey requests. Try again shortly.', 429);
    }
  }
  const challenge = randomBytes(32).toString('base64url');
  challenges.set(challenge, {
    challenge,
    userId,
    expiresAt: Date.now() + CHALLENGE_TTL_MS,
  });
  return challenge;
}

function consumeChallenge(challenge: string, expectedUserId?: string): boolean {
  const entry = challenges.get(challenge);
  if (!entry) return false;
  challenges.delete(challenge);
  if (entry.expiresAt < Date.now()) return false;
  // A registration challenge must have been issued to this exact user (not an anonymous login one).
  if (expectedUserId !== undefined && entry.userId !== expectedUserId) return false;
  return true;
}

export async function listUserPasskeys(db: MayoDB, userId: string) {
  return await execAll(db
    .select({
      id: passkeys.id,
      name: passkeys.name,
      credentialId: passkeys.credentialId,
      algorithm: passkeys.algorithm,
      counter: passkeys.counter,
      createdAt: passkeys.createdAt,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(desc(passkeys.createdAt)));
}

export async function deletePasskey(db: MayoDB, userId: string, id: string): Promise<void> {
  await execRun(db.delete(passkeys)
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId))));
}

/** COSE algorithms we accept: ES256 (P-256), RS256, EdDSA (Ed25519). */
export const PASSKEY_ALGORITHMS = [-7, -257, -8] as const;

function regError(code: string, message: string): AuthError {
  return new AuthError(code, message, 400);
}

/** Converts a COSE_Key (RFC 9053) to SPKI DER, the format login verification stores and uses. */
function coseToSpki(cose: CborValue): { spki: Buffer; algorithm: number } {
  if (!(cose instanceof Map)) throw regError('INVALID_PUBLIC_KEY', 'Passkey public key is not a COSE key.');
  const kty = cose.get(1);
  const alg = cose.get(3);
  const bytes = (label: number): string => {
    const v = cose.get(label);
    if (!Buffer.isBuffer(v) || v.length === 0) throw regError('INVALID_PUBLIC_KEY', 'Passkey public key is incomplete.');
    return v.toString('base64url');
  };
  let jwk: JsonWebKey;
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: bytes(-2), y: bytes(-3) };
  else if (kty === 3 && alg === -257) jwk = { kty: 'RSA', n: bytes(-1), e: bytes(-2) };
  else if (kty === 1 && alg === -8 && cose.get(-1) === 6) jwk = { kty: 'OKP', crv: 'Ed25519', x: bytes(-2) };
  else throw regError('UNSUPPORTED_ALGORITHM', 'Passkey algorithm is not supported (use ES256, RS256 or EdDSA).');
  try {
    const spki = createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'der', type: 'spki' });
    return { spki, algorithm: alg };
  } catch {
    throw regError('INVALID_PUBLIC_KEY', 'Passkey public key is invalid.');
  }
}

/**
 * Verifies a WebAuthn registration (WebAuthn §7.1) and stores the credential.
 * The credential id and public key come only from the authenticator data inside the
 * attestation object; nothing the client sends alongside it is trusted.
 * Attestation statements are not verified (no attestation trust / certificate chain):
 * any `fmt` is accepted, since Mayo does not restrict which authenticators users may use.
 */
export async function registerPasskeyCredential(
  db: MayoDB,
  input: {
    userId: string;
    name: string;
    clientDataJSON: string;
    attestationObject: string;
  }
) {
  let clientData: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    clientData = JSON.parse(Buffer.from(input.clientDataJSON, 'base64url').toString('utf8')) as typeof clientData;
  } catch {
    throw regError('INVALID_PASSKEY', 'Invalid WebAuthn clientDataJSON.');
  }
  if (clientData === null || typeof clientData !== 'object' || clientData.type !== 'webauthn.create' || typeof clientData.challenge !== 'string') {
    throw regError('INVALID_PASSKEY', 'Invalid WebAuthn clientDataJSON.');
  }
  if (!consumeChallenge(clientData.challenge, input.userId)) {
    throw regError('INVALID_CHALLENGE', 'Passkey registration challenge expired or invalid.');
  }
  const rp = getPasskeyRelyingParty();
  if (typeof clientData.origin !== 'string' || !rp.origins.includes(clientData.origin)) {
    throw regError('INVALID_ORIGIN', 'Passkey origin does not match this site.');
  }

  let attestation: CborValue;
  try {
    attestation = decodeCbor(Buffer.from(input.attestationObject, 'base64url'));
  } catch {
    throw regError('INVALID_ATTESTATION', 'Malformed WebAuthn attestationObject.');
  }
  const authData = attestation instanceof Map ? attestation.get('authData') : undefined;
  if (
    !(attestation instanceof Map) ||
    typeof attestation.get('fmt') !== 'string' ||
    !(attestation.get('attStmt') instanceof Map) ||
    !Buffer.isBuffer(authData)
  ) {
    throw regError('INVALID_ATTESTATION', 'Malformed WebAuthn attestationObject.');
  }

  // authData: rpIdHash(32) | flags(1) | signCount(4) | aaguid(16) | credIdLen(2) | credId | COSE key | [extensions]
  if (authData.length < 55) throw regError('INVALID_ATTESTATION', 'WebAuthn authenticatorData too short.');
  if (!authData.subarray(0, 32).equals(createHash('sha256').update(rp.rpId).digest())) {
    throw regError('INVALID_RP_ID', 'Passkey relying-party id does not match this site.');
  }
  const flags = authData[32]!;
  if ((flags & 0x01) === 0) throw regError('USER_NOT_PRESENT', 'Passkey user-presence flag not set.');
  if (isPasskeyUserVerificationRequired() && (flags & 0x04) === 0) {
    throw regError('USER_NOT_VERIFIED', 'Passkey user-verification flag not set.');
  }
  if ((flags & 0x40) === 0) throw regError('INVALID_ATTESTATION', 'No attested credential data in registration.');
  const signCount = authData.readUInt32BE(33);
  const credIdLen = authData.readUInt16BE(53);
  if (credIdLen < 1 || credIdLen > 1023 || 55 + credIdLen >= authData.length) {
    throw regError('INVALID_ATTESTATION', 'Invalid credential id in authenticatorData.');
  }
  const credentialId = authData.subarray(55, 55 + credIdLen).toString('base64url');
  let coseKey: CborValue;
  let keyEnd: number;
  try {
    [coseKey, keyEnd] = decodeCborItem(authData, 55 + credIdLen);
    // Extension data (ED flag) may follow the key; otherwise nothing may.
    if (flags & 0x80) {
      const [ext, extEnd] = decodeCborItem(authData, keyEnd);
      if (!(ext instanceof Map)) throw new CborError('Extensions must be a map');
      keyEnd = extEnd;
    }
  } catch {
    throw regError('INVALID_ATTESTATION', 'Malformed credential public key.');
  }
  if (keyEnd !== authData.length) throw regError('INVALID_ATTESTATION', 'Trailing bytes in authenticatorData.');
  const { spki, algorithm } = coseToSpki(coseKey);

  const existing = await execGet(db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.credentialId, credentialId)));
  if (existing) throw new AuthError('PASSKEY_EXISTS', 'This passkey is already registered.', 409);

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const name = input.name.trim() || 'Passkey';
  await execRun(db.insert(passkeys)
    .values({
      id,
      userId: input.userId,
      credentialId,
      publicKeySpki: spki.toString('base64url'),
      algorithm,
      counter: signCount,
      name,
      createdAt,
    }));

  return { id, name, credentialId, createdAt };
}

export async function verifyPasskeyLogin(
  db: MayoDB,
  input: {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    ipAddress?: string;
    userAgent?: string;
  }
): Promise<UserSession> {
  const clientDataBuf = Buffer.from(input.clientDataJSON, 'base64url');
  let clientData: { type?: string; challenge?: string; origin?: string };
  try {
    clientData = JSON.parse(clientDataBuf.toString('utf8')) as typeof clientData;
  } catch {
    throw new AuthError('INVALID_PASSKEY', 'Invalid WebAuthn clientDataJSON.', 401);
  }

  if (clientData.type !== 'webauthn.get' || !clientData.challenge) {
    throw new AuthError('INVALID_PASSKEY', 'Invalid WebAuthn clientDataJSON.', 401);
  }
  if (!consumeChallenge(clientData.challenge)) {
    throw new AuthError('INVALID_CHALLENGE', 'Passkey login challenge expired or invalid.', 401);
  }

  // WebAuthn §7.2: origin, rpIdHash and the user-present flag must be checked server-side.
  const rp = getPasskeyRelyingParty();
  if (!clientData.origin || !rp.origins.includes(clientData.origin)) {
    throw new AuthError('INVALID_ORIGIN', 'Passkey origin does not match this site.', 401);
  }
  const authDataBuf = Buffer.from(input.authenticatorData, 'base64url');
  if (authDataBuf.length < 37) {
    throw new AuthError('INVALID_PASSKEY', 'Invalid WebAuthn authenticatorData.', 401);
  }
  const expectedRpIdHash = createHash('sha256').update(rp.rpId).digest();
  if (!authDataBuf.subarray(0, 32).equals(expectedRpIdHash)) {
    throw new AuthError('INVALID_RP_ID', 'Passkey relying-party id does not match this site.', 401);
  }
  const flags = authDataBuf[32] ?? 0;
  if ((flags & 0x01) === 0) {
    throw new AuthError('USER_NOT_PRESENT', 'Passkey user-presence flag not set.', 401);
  }
  if (isPasskeyUserVerificationRequired() && (flags & 0x04) === 0) {
    throw new AuthError('USER_NOT_VERIFIED', 'Passkey user-verification flag not set.', 401);
  }
  const signCount = authDataBuf.readUInt32BE(33);

  const passkeyRow = await execGet(db
    .select()
    .from(passkeys)
    .where(eq(passkeys.credentialId, input.credentialId)));

  if (!passkeyRow) {
    throw new AuthError('PASSKEY_NOT_FOUND', 'Unrecognized passkey credential.', 401);
  }

  const clientDataHash = createHash('sha256').update(clientDataBuf).digest();
  const signedData = Buffer.concat([authDataBuf, clientDataHash]);
  const signatureBuf = Buffer.from(input.signature, 'base64url');
  const spkiDer = Buffer.from(passkeyRow.publicKeySpki, 'base64url');
  const pubKey = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });

  // EdDSA signs the message itself (no separate digest); ES256/RS256 use SHA-256.
  const isValid = verify(passkeyRow.algorithm === -8 ? null : 'sha256', signedData, pubKey, signatureBuf);
  if (!isValid) {
    throw new AuthError('INVALID_SIGNATURE', 'Passkey cryptographic signature failed.', 401);
  }

  const user = await execGet(db.select().from(users).where(eq(users.id, passkeyRow.userId)));
  if (!user || user.status !== 'active') {
    throw new AuthError('AUTH_DISABLED', 'User account is disabled.', 403);
  }

  // Sign counter: authenticators that support it must strictly increase (clone detection).
  // Both 0 means the authenticator doesn't implement counters, which the spec allows.
  if ((signCount !== 0 || passkeyRow.counter !== 0) && signCount <= passkeyRow.counter) {
    throw new AuthError('PASSKEY_COUNTER', 'Passkey sign counter did not increase (possible cloned authenticator).', 401);
  }

  await execRun(db.update(passkeys)
    .set({ counter: signCount })
    .where(eq(passkeys.id, passkeyRow.id)));

  const sessionId = randomBytes(32).toString('hex');
  const sessionIdHash = hashSessionToken(sessionId);
  const expiresAt = new Date(Date.now() + getSessionTtlMs());
  await execRun(db.insert(sessions)
    .values({
      id: sessionIdHash,
      userId: user.id,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      expiresAt: expiresAt.toISOString(),
    }));

  const perms = (await execAll(db
    .select({ permissionId: rolePermissions.permissionId })
    .from(rolePermissions)
    .where(eq(rolePermissions.roleId, user.roleId))))
    .map((r) => r.permissionId);

  // Ensure role exists
  await execGet(db.select().from(roles).where(eq(roles.id, user.roleId)));

  return {
    sessionId,
    expiresAt,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl ?? null,
      roleId: user.roleId,
      permissions: perms,
    },
  };
}
