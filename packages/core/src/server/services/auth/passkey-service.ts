/**
 * @module services/auth/passkey-service.ts
 * @description WebAuthn / Passkey registration & assertion verification using Node's built-in `node:crypto`.
 */

import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { AstroPressDB } from '../../db/client.js';
import { passkeys, roles, rolePermissions, sessions, users } from '../../db/schema.js';
import { AuthError, hashSessionToken, SESSION_TTL_MS, type UserSession } from './auth-service.js';

interface ChallengeEntry {
  challenge: string;
  userId?: string;
  expiresAt: number;
}

const challenges = new Map<string, ChallengeEntry>();
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export function createPasskeyChallenge(userId?: string): string {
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

export function listUserPasskeys(db: AstroPressDB, userId: string) {
  return db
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
    .orderBy(desc(passkeys.createdAt))
    .all();
}

export function deletePasskey(db: AstroPressDB, userId: string, id: string): void {
  db.delete(passkeys)
    .where(and(eq(passkeys.id, id), eq(passkeys.userId, userId)))
    .run();
}

export function registerPasskeyCredential(
  db: AstroPressDB,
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
  db.insert(passkeys)
    .values({
      id,
      userId: input.userId,
      credentialId: input.credentialId,
      publicKeySpki: input.publicKeySpkiBase64Url,
      algorithm: input.algorithm ?? -7,
      counter: 0,
      name: input.name.trim() || 'Passkey',
      createdAt,
    })
    .run();

  return { id, name: input.name.trim() || 'Passkey', credentialId: input.credentialId, createdAt };
}

export function verifyPasskeyLogin(
  db: AstroPressDB,
  input: {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    ipAddress?: string;
    userAgent?: string;
  }
): UserSession {
  const clientDataBuf = Buffer.from(input.clientDataJSON, 'base64url');
  const clientData = JSON.parse(clientDataBuf.toString('utf8')) as {
    type?: string;
    challenge?: string;
  };

  if (clientData.type !== 'webauthn.get' || !clientData.challenge) {
    throw new AuthError('INVALID_PASSKEY', 'Invalid WebAuthn clientDataJSON.', 401);
  }
  if (!consumeChallenge(clientData.challenge)) {
    throw new AuthError('INVALID_CHALLENGE', 'Passkey login challenge expired or invalid.', 401);
  }

  const passkeyRow = db
    .select()
    .from(passkeys)
    .where(eq(passkeys.credentialId, input.credentialId))
    .get();

  if (!passkeyRow) {
    throw new AuthError('PASSKEY_NOT_FOUND', 'Unrecognized passkey credential.', 401);
  }

  const authDataBuf = Buffer.from(input.authenticatorData, 'base64url');
  const clientDataHash = createHash('sha256').update(clientDataBuf).digest();
  const signedData = Buffer.concat([authDataBuf, clientDataHash]);
  const signatureBuf = Buffer.from(input.signature, 'base64url');
  const spkiDer = Buffer.from(passkeyRow.publicKeySpki, 'base64url');
  const pubKey = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });

  const isValid = verify('sha256', signedData, pubKey, signatureBuf);
  if (!isValid) {
    throw new AuthError('INVALID_SIGNATURE', 'Passkey cryptographic signature failed.', 401);
  }

  const user = db.select().from(users).where(eq(users.id, passkeyRow.userId)).get();
  if (!user || user.status !== 'active') {
    throw new AuthError('AUTH_DISABLED', 'User account is disabled.', 403);
  }

  db.update(passkeys)
    .set({ counter: passkeyRow.counter + 1 })
    .where(eq(passkeys.id, passkeyRow.id))
    .run();

  const sessionId = randomBytes(32).toString('hex');
  const sessionIdHash = hashSessionToken(sessionId);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  db.insert(sessions)
    .values({
      id: sessionIdHash,
      userId: user.id,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      expiresAt: expiresAt.toISOString(),
    })
    .run();

  const perms = db
    .select({ permissionId: rolePermissions.permissionId })
    .from(rolePermissions)
    .where(eq(rolePermissions.roleId, user.roleId))
    .all()
    .map((r) => r.permissionId);

  // Ensure role exists
  db.select().from(roles).where(eq(roles.id, user.roleId)).get();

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
