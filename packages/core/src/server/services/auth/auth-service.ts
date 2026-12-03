/**
 * @module services/auth/auth-service.ts
 * @description Authentication and session lifecycle management for mayo.
 *
 * Related: TASK-201, FR-AUTH-001, FR-AUTH-002, modules/auth-and-rbac.md
 */

import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { eq, lt, or } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { getSiteDir } from '../../config/paths.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import type { users as usersSchema } from '../../db/schema.js';
import { verifyDummyPassword, verifyPassword } from './password.js';
import { getEnvConfig } from '../../config/env.js';

export function getSessionCookieName(): string {
  return getEnvConfig().SESSION_COOKIE_NAME;
}

export function getSessionTtlMs(): number {
  return getEnvConfig().SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
}

export const SESSION_COOKIE_NAME = 'mayo_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (default fallback)

export interface AuthenticatedUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roleId: string;
  permissions: string[];
}

export interface UserSession {
  sessionId: string;
  user: AuthenticatedUser;
  expiresAt: Date;
  /** An AI client: `X-Mayo-AI` header or an application password named "AI …". */
  aiClient?: boolean;
}

export class AuthError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 401) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export async function getPermissionsForRole(db: MayoDB, roleId: string): Promise<string[]> {
  const { rolePermissions } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ permissionId: rolePermissions.permissionId })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId))
  );

  return rows.map((r) => r.permissionId);
}

/**
 * Authenticates a user by email or username and creates a persistent DB session.
 */
/** Checks email/username + password and account status. Returns the user row; creates no session. */
export async function verifyCredentials(
  db: MayoDB,
  params: { identifier: string; password: string } // identifier: email or username
): Promise<typeof usersSchema.$inferSelect> {
  const { users } = schemaFor(db);
  const normalized = params.identifier.trim().toLowerCase();

  const user = await execGet(
    db
      .select()
      .from(users)
      .where(or(eq(users.email, normalized), eq(users.username, params.identifier.trim())))
  );

  if (!user) {
    await verifyDummyPassword(params.password);
    throw new AuthError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password provided.', 401);
  }

  const isValid = await verifyPassword(user.passwordHash, params.password);
  if (!isValid) {
    throw new AuthError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password provided.', 401);
  }

  if (user.status !== 'active') {
    throw new AuthError(
      'AUTH_ACCOUNT_DISABLED',
      'Your account is currently suspended or pending activation.',
      403
    );
  }

  return user;
}

/** Creates a session for an already-authenticated user. */
export async function createUserSession(
  db: MayoDB,
  user: typeof usersSchema.$inferSelect,
  params: { ipAddress?: string; userAgent?: string } = {}
): Promise<UserSession> {
  const { sessions } = schemaFor(db);
  const sessionId = generateSessionToken();
  const sessionIdHash = hashSessionToken(sessionId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + getSessionTtlMs());

  await execRun(
    db.insert(sessions).values({
      id: sessionIdHash,
      userId: user.id,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ?? null,
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
    })
  );

  const perms = await getPermissionsForRole(db, user.roleId);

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

/**
 * Resolves and validates an active session token. Returns null if missing, expired, or inactive.
 */
export async function resolveSession(db: MayoDB, sessionId: string | undefined): Promise<UserSession | null> {
  if (!sessionId || sessionId.length < 16) {
    return null;
  }

  const { sessions, users } = schemaFor(db);
  const sessionIdHash = hashSessionToken(sessionId);
  const row = await execGet(
    db
      .select({
        sessionId: sessions.id,
        expiresAt: sessions.expiresAt,
        userId: users.id,
        username: users.username,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        roleId: users.roleId,
        status: users.status,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.id, sessionIdHash))
  );

  if (!row) {
    return null;
  }

  const expiresAt = new Date(row.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    // Clean up expired session lazily
    await execRun(db.delete(sessions).where(eq(sessions.id, sessionIdHash)));
    return null;
  }

  if (row.status !== 'active') {
    return null;
  }

  const perms = await getPermissionsForRole(db, row.roleId);

  return {
    sessionId: row.sessionId,
    expiresAt,
    user: {
      id: row.userId,
      username: row.username,
      email: row.email,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl ?? null,
      roleId: row.roleId,
      permissions: perms,
    },
  };
}

/**
 * Revokes a session from the database.
 */
export async function revokeSession(db: MayoDB, sessionId: string): Promise<void> {
  const { sessions } = schemaFor(db);
  await execRun(db.delete(sessions).where(eq(sessions.id, hashSessionToken(sessionId))));
}

/**
 * Removes all expired sessions from the database.
 */
export async function cleanupExpiredSessions(db: MayoDB): Promise<void> {
  const { sessions } = schemaFor(db);
  await execRun(db.delete(sessions).where(lt(sessions.expiresAt, new Date().toISOString())));
}

/** Sweeps expired sessions now and then every `intervalMs` (default 6 h). Returns a stop function. */
export function startSessionCleanup(intervalMs: number = 6 * 60 * 60 * 1000): () => void {
  const sweep = () => {
    try {
      const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
      void cleanupExpiredSessions(getDatabase(dbPath).db).catch(() => {
        // Next sweep retries; an expired row is harmless because resolveSession rejects it.
      });
    } catch {
      // Database not created yet (before setup).
    }
  };
  sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
