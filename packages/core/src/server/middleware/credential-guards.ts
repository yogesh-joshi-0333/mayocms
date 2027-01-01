/**
 * @module middleware/credential-guards.ts
 * @description Guards for adding or removing a way to sign in (app password, passkey, two-factor). Shared by every
 * route that does so, so that none can be a way around the others.
 */
import type { NextFunction, Request, Response } from 'express';
import { join } from 'node:path';
import { z } from 'zod';
import { getSiteDir } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { AuthError, verifyCredentials } from '../services/auth/auth-service.js';
import { API_VERSION } from '../http/api-version.js';
import { getSharedState } from '../services/shared/shared-state.js';

/**
 * Credentials (app passwords, passkeys, two-factor) are managed from a signed-in browser session only, never
 * with an app password: otherwise a leaked app password could mint a new one or a passkey and outlive its
 * own revocation (WordPress refuses the same).
 */
export function signedInOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.userSession?.sessionId !== 'app-password') {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    error: { code: 'SIGN_IN_REQUIRED', message: 'Manage passwords, passkeys and two-factor sign-in from a signed-in browser, not with an app password.', httpStatus: 403 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

/**
 * Adding a way to sign in (an authenticator, an application password, a passkey) needs the current password again:
 * a stolen or left-open session must not be enough to plant a lasting way back in. A wrong password answers 403
 * (not 401, which would look like an expired session).
 */
/**
 * Wrong current-password guesses are budgeted per account, not only per
 * address: a stolen session guessing from many addresses must not get a
 * fresh budget each time. Ten failures in fifteen minutes pauses every
 * credential change for the account; a correct password clears the count.
 */
export const MAX_CONFIRM_PASSWORD_FAILURES = 10;
const CONFIRM_FAILURE_WINDOW_MS = 15 * 60_000;
const CONFIRM_FAILURE_SPACE = 'rl:confirm-password-failures';

/** Checks the current password for `user`, counting failures against the account budget. */
export async function verifyCurrentPassword(user: { id: string; username: string }, password: string): Promise<void> {
  const state = getSharedState();
  const failures = (await state.counts(CONFIRM_FAILURE_SPACE, [user.id])).get(user.id) ?? 0;
  if (failures >= MAX_CONFIRM_PASSWORD_FAILURES) {
    throw new AuthError('RATE_LIMITED', 'Too many wrong-password attempts for this account. Please try again in 15 minutes.', 429);
  }
  const { db } = getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
  try {
    await verifyCredentials(db, { identifier: user.username, password });
  } catch (err) {
    if (err instanceof AuthError && err.httpStatus === 401) {
      await state.hit(CONFIRM_FAILURE_SPACE, user.id, CONFIRM_FAILURE_WINDOW_MS);
    }
    throw err;
  }
  await state.take(CONFIRM_FAILURE_SPACE, user.id);
}

export async function confirmCurrentPassword(req: Request): Promise<void> {
  const parsed = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) throw new AuthError('PASSWORD_REQUIRED', 'Enter your current password to continue.', 403);
  try {
    await verifyCurrentPassword(req.userSession!.user, parsed.data.password);
  } catch (err) {
    if (err instanceof AuthError && err.httpStatus === 401) throw new AuthError('PASSWORD_INCORRECT', 'That password is not correct.', 403);
    throw err;
  }
}

/**
 * A scoped API credential may only use its scopes. Routes that need no
 * permission (the signed-in person's own bell, preferences) would otherwise
 * be open to every scoped token, whatever its scopes say, so they refuse
 * scoped credentials outright. A browser session and a legacy unscoped app
 * password (full owner permissions, as before) pass.
 */
export function scopedCredentialRefused(req: Request, res: Response, next: NextFunction): void {
  if (req.userSession?.credentialScopes === undefined) {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    error: { code: 'TOKEN_SCOPE', message: 'This API credential does not have a scope for this.', httpStatus: 403 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}
