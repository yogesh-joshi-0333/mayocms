/**
 * @module services/auth/app-passwords.ts
 * @description WordPress-equivalent Application Passwords (24-char API tokens)
 * hashed with SHA-256 for headless/Basic Auth API access.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { AstroPressDB } from '../../db/client.js';
import { applicationPasswords, users } from '../../db/schema.js';
import { getPermissionsForRole, type AuthenticatedUser } from './auth-service.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

function generateToken24(): string {
  const bytes = randomBytes(24);
  let out = '';
  for (let i = 0; i < 24; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createApplicationPassword(
  db: AstroPressDB,
  userId: string,
  name: string
): { id: string; name: string; token: string; createdAt: string } {
  const id = randomUUID();
  const token = generateToken24();
  const nowIso = new Date().toISOString();

  db.insert(applicationPasswords)
    .values({
      id,
      userId,
      name: name.trim(),
      tokenHash: sha256(token),
      createdAt: nowIso,
    })
    .run();

  return { id, name: name.trim(), token, createdAt: nowIso };
}

export function listApplicationPasswords(db: AstroPressDB, userId: string) {
  return db
    .select({
      id: applicationPasswords.id,
      name: applicationPasswords.name,
      lastUsedAt: applicationPasswords.lastUsedAt,
      createdAt: applicationPasswords.createdAt,
    })
    .from(applicationPasswords)
    .where(eq(applicationPasswords.userId, userId))
    .orderBy(desc(applicationPasswords.createdAt))
    .all();
}

export function revokeApplicationPassword(db: AstroPressDB, userId: string, id: string): void {
  db.delete(applicationPasswords)
    .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId)))
    .run();
}

export function verifyBasicAuthAppPassword(
  db: AstroPressDB,
  authHeader: string | undefined
): AuthenticatedUser | null {
  if (!authHeader || !authHeader.startsWith('Basic ')) return null;
  let decoded = '';
  try {
    decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
  } catch {
    return null;
  }

  const colonIdx = decoded.indexOf(':');
  if (colonIdx <= 0) return null;
  const username = decoded.slice(0, colonIdx).trim();
  const token = decoded.slice(colonIdx + 1).trim();
  if (!username || !token) return null;

  const user = db.select().from(users).where(eq(users.username, username)).get();
  if (!user || user.status !== 'active') return null;

  const tokenHash = sha256(token);
  const match = db
    .select({ id: applicationPasswords.id })
    .from(applicationPasswords)
    .where(
      and(
        eq(applicationPasswords.userId, user.id),
        eq(applicationPasswords.tokenHash, tokenHash)
      )
    )
    .get();

  if (!match) return null;

  db.update(applicationPasswords)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(applicationPasswords.id, match.id))
    .run();

  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl ?? null,
    roleId: user.roleId,
    permissions: getPermissionsForRole(db, user.roleId),
  };
}
