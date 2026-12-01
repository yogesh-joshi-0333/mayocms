/**
 * @module services/auth/passkey-service.ts
 * @description WebAuthn / Passkey registration & assertion verification using Node's built-in `node:crypto`.
 */

import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { passkeys, roles, rolePermissions, sessions, users } from '../../db/schema.js';
import { AuthError, getSessionTtlMs, hashSessionToken, type UserSession } from './auth-service.js';
import { getEnvConfig } from '../../config/env.js';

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
  if (expectedUserId && entry.userId && entry.userId !== expectedUserId) return false;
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

export async function registerPasskeyCredential(
  db: MayoDB,
  input: {
    userId: string;
    name: string;
    credentialId: string;
    publicKeySpkiBase64Url: string;
    algorithm?: number;
    challenge: string;
  }
) {
  if (!consumeChallenge(input.challenge, input.userId)) {
    throw new AuthError('INVALID_CHALLENGE', 'Passkey registration challenge expired or invalid.', 400);
  }

  // Validate SPKI public key parses cleanly in Node crypto
  const der = Buffer.from(input.publicKeySpkiBase64Url, 'base64url');
  createPublicKey({ key: der, format: 'der', type: 'spki' });

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  await execRun(db.insert(passkeys)
    .values({
      id,
      userId: input.userId,
      credentialId: input.credentialId,
      publicKeySpki: input.publicKeySpkiBase64Url,
      algorithm: input.algorithm ?? -7,
      counter: 0,
      name: input.name.trim() || 'Passkey',
      createdAt,
    }));

  return { id, name: input.name.trim() || 'Passkey', credentialId: input.credentialId, createdAt };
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

  const isValid = verify('sha256', signedData, pubKey, signatureBuf);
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
