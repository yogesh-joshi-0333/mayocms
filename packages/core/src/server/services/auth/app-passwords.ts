/**
 * @module services/auth/app-passwords.ts
 * @description WordPress-equivalent Application Passwords (24-char API tokens)
 * hashed with SHA-256 for headless/Basic Auth API access.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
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

export async function createApplicationPassword(
  db: MayoDB,
  userId: string,
  name: string,
  options: { expiresInDays?: number } = {}
): Promise<{ id: string; name: string; token: string; createdAt: string; expiresAt: string | null }> {
  const id = randomUUID();
  const token = generateToken24();
  const now = new Date();
  const nowIso = now.toISOString();
  // No expiry unless asked for: existing passwords (and callers) keep working as before.
  const expiresAt =
    options.expiresInDays === undefined
      ? null
      : new Date(now.getTime() + options.expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  await execRun(
    db.insert(applicationPasswords).values({
      id,
      userId,
      name: name.trim(),
      tokenHash: sha256(token),
      expiresAt,
      createdAt: nowIso,
    })
  );

  return { id, name: name.trim(), token, createdAt: nowIso, expiresAt };
}

export async function listApplicationPasswords(db: MayoDB, userId: string) {
  return execAll(
    db
      .select({
        id: applicationPasswords.id,
        name: applicationPasswords.name,
        expiresAt: applicationPasswords.expiresAt,
        lastUsedAt: applicationPasswords.lastUsedAt,
        createdAt: applicationPasswords.createdAt,
      })
      .from(applicationPasswords)
      .where(eq(applicationPasswords.userId, userId))
      .orderBy(desc(applicationPasswords.createdAt))
  );
}

export async function revokeApplicationPassword(db: MayoDB, userId: string, id: string): Promise<void> {
  await execRun(
    db
      .delete(applicationPasswords)
      .where(and(eq(applicationPasswords.id, id), eq(applicationPasswords.userId, userId)))
  );
}

export async function verifyBasicAuthAppPassword(
  db: MayoDB,
  authHeader: string | undefined
): Promise<(AuthenticatedUser & { appPasswordName: string; appPasswordId: string }) | null> {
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

  const user = await execGet(db.select().from(users).where(eq(users.username, username)));
  if (!user || user.status !== 'active') return null;

  const tokenHash = sha256(token);
  const match = await execGet(
    db
      .select({ id: applicationPasswords.id, name: applicationPasswords.name, expiresAt: applicationPasswords.expiresAt })
      .from(applicationPasswords)
      .where(
        and(
          eq(applicationPasswords.userId, user.id),
          eq(applicationPasswords.tokenHash, tokenHash)
        )
      )
  );

  if (!match) return null;

  // An expired password is refused like a wrong one, and does not count as used.
  // A malformed expiry fails closed too: it must never read as "never expires".
  if (match.expiresAt) {
    const expiresMs = Date.parse(match.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  }

  await execRun(
    db
      .update(applicationPasswords)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(applicationPasswords.id, match.id))
  );

  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl ?? null,
    roleId: user.roleId,
    permissions: await getPermissionsForRole(db, user.roleId),
    appPasswordName: match.name,
    appPasswordId: match.id,
  };
}

/** An application password named "AI …" (e.g. "AI: desktop assistant") marks its caller as an AI client. */
export function isAiAppPasswordName(name: string): boolean {
  return /^ai\b/i.test(name.trim());
}
