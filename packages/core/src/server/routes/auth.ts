/**
 * @module routes/auth.ts
 * @description Authentication REST endpoints (/api/v1/auth/login, /me, /logout).
 *
 * Related: TASK-201, FR-AUTH-001, architecture/api-design.md
 */

import { plainValidationMessage } from '../http/validation-message.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { listAudit, recordAudit } from '../services/audit/audit-log-service.js';
import { alertOnNewDevice } from '../services/auth/new-device-alert.js';
import { createLogger } from '../logger.js';
import { isEmailConfigured } from '../services/email/mailer.js';
import { notifyCredentialChange } from '../services/auth/credential-notice.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { secureCookie } from '../config/secure-cookie.js';
import { confirmCurrentPassword, scopedCredentialRefused, signedInOnly, verifyCurrentPassword } from '../middleware/credential-guards.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import {
  changeEmail,
  confirmPasswordReset,
  createInvite,
  NewPasswordSchema,
  requestEmailChange,
  requestPasswordReset,
  sendEmailVerification,
  verifyEmailToken,
} from '../services/auth/password-reset.js';
import { hashPassword } from '../services/auth/password.js';
import {
  beginTotpSetup,
  disableTotp,
  enableTotp,
  getTotpStatus,
  isTotpEnabled,
  hasPendingTotpSetup,
  issueLoginTicket,
  isTotpLocked,
  totpLockedError,
  regenerateRecoveryCodes,
  countRecoveryCodes,
  redeemLoginTicket,
} from '../services/auth/totp-service.js';
import { getPublicSiteSettings } from '../services/content/public-content-service.js';
import { and, eq, ne, or, sql, isNull } from 'drizzle-orm';
import { execGet, execRun, execAll } from '../db/async-adapter.js';
import { join } from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDatabase, schemaFor } from '../db/client.js';
import { refuseUntilMfa, requireAuth } from '../middleware/auth.js';
import { mustEnrolMfa } from '../services/auth/mfa-policy.js';
import { AuthError, getSessionCookieName, getSessionTtlMs, hashSessionToken, createUserSession, listUserSessions, truncateIp, revokeUserSession, revokeOtherSessions, verifyCredentials, resolveSession, revokeSession, accountNotActiveError } from '../services/auth/auth-service.js';
import {
  countLiveApplicationPasswords,
  createApplicationPassword,
  endAllApplicationPasswords,
  hasLiveApplicationPasswordWithName,
  extendApplicationPassword,
  listApplicationPasswords,
  renameApplicationPassword,
  revokeApplicationPassword,
  rotateApplicationPassword,
  validateScopes,
  deleteExpiredApplicationPasswords,
} from '../services/auth/app-passwords.js';
import { MAX_TOTP_TICKETS, clearLoginFailures, clearLoginLockout } from '../services/auth/login-lockout.js';
import { exportPersonalData } from '../services/privacy/personal-data.js';
import {
  createPasskeyChallenge,
  getPasskeyRelyingParty,
  getPasskeyUserVerification,
  deletePasskey,
  listUserPasskeys,
  renamePasskey,
  registerPasskeyCredential,
  verifyPasskeyLogin,
} from '../services/auth/passkey-service.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getEnvConfig } from '../config/env.js';
import { getSharedState, memorySharedState } from '../services/shared/shared-state.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { pageParams, paginate, sendError, setPaginationLinks } from '../http/respond.js';
import { isReservedUsername } from '../services/auth/reserved-usernames.js';

const authLogger = createLogger();

const LoginInputSchema = z
  .object({
    email: z.string().trim().min(1, 'Email or username is required').max(200),
    password: z.string().min(1, 'Password is required').max(200),
  })
  .strict();

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Attempts allowed per address in a window, as a multiple of the per-account limit. */
const IP_BUDGET_FACTOR = 4;
const TOTP_TICKET_WINDOW_MS = 15 * 60_000;

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

/** Counts a login attempt for `key`; false once it is over the limit (shared across servers in db mode). */
async function consumeRateLimitKey(key: string, maxAttempts: number, now: number): Promise<boolean> {
  const { count } = await getSharedState().hit('login', key, LOGIN_WINDOW_MS, now);
  return count <= maxAttempts;
}

async function checkLoginRateLimit(ip: string, identifier?: string): Promise<boolean> {
  const maxAttempts = getEnvConfig().LOGIN_RATE_LIMIT_MAX;
  if (maxAttempts <= 0) return true;

  const now = Date.now();
  // One address gets a larger budget than one account (several people may share it), and signing in does not give
  // it back: otherwise an attacker with one real account could sign in between batches of guesses at other accounts.
  if (!(await consumeRateLimitKey(`ip:${ip}`, maxAttempts * IP_BUDGET_FACTOR, now))) {
    return false;
  }
  if (identifier) {
    const normalized = identifier.trim().toLowerCase();
    if (normalized) {
      // One account, one budget: a guess counts against the username AND the
      // email address alike (clearLoginFailures clears both), so alternating
      // the two names cannot double the guesses. An unknown name counts only
      // as typed, and the answer is the same either way.
      const keys = new Set([normalized]);
      try {
        const { db } = getDatabase(getDbPath());
        const { users } = schemaFor(db);
        const account = await execGet(
          db
            .select({ username: users.username, email: users.email })
            .from(users)
            .where(or(sql`lower(${users.email}) = ${normalized}`, sql`lower(${users.username}) = ${normalized}`))
        );
        if (account) {
          keys.add(account.username.trim().toLowerCase());
          keys.add(account.email.trim().toLowerCase());
        }
      } catch {
        // No database yet (before install): the typed name still counts.
      }
      let allowed = true;
      for (const key of keys) {
        if (key && !(await consumeRateLimitKey(`acct:${key}`, maxAttempts, now))) allowed = false;
      }
      if (!allowed) return false;
    }
  }
  return true;
}

/** The browser name text sent with a request, cut short, for the sign-in history. */
function deviceOf(req: Request): string | undefined {
  const ua = req.get('user-agent');
  return ua ? ua.slice(0, 200) : undefined;
}

export function resetLoginRateLimits(): void {
  memorySharedState.clear('login');
}

/** Creates the session, sets the cookie, fires wp_login and sends the user payload. */
async function completeLogin(
  req: Request,
  res: Response,
  user: Parameters<typeof createUserSession>[1],
  clientIp: string
): Promise<void> {
  const { db } = getDatabase(getDbPath());
  const session = await createUserSession(db, user, { ipAddress: clientIp, userAgent: req.get('user-agent') });
  await alertOnNewDevice(db, session.user, deviceOf(req), clientIp);
  await recordAudit(db, { actorId: session.user.id, action: 'auth.login', targetType: 'user', targetId: session.user.id, details: { ip: clientIp, device: deviceOf(req) } });
  void pluginEngine.hooks.emit('wp_login', {
    userId: session.user.id,
    username: session.user.username,
    ipAddress: clientIp,
  });
  res.cookie(getSessionCookieName(), session.sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(req),
    maxAge: getSessionTtlMs(),
    path: '/',
  });
  res.status(200).json({
    success: true,
    data: {
      user: {
        id: session.user.id,
        username: session.user.username,
        email: session.user.email,
        displayName: session.user.displayName,
        avatarUrl: session.user.avatarUrl,
        role: session.user.roleId,
        permissions: session.user.permissions,
      },
    },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

/** The wrong-code attempt, per sign-in ticket, that sends the owner a security notice. */
const WRONG_CODE_NOTICE_AT = 3;

export function authRouter(): Router {
  const router = Router();
  // Everything here is personal or a shown-once secret (a two-factor seed,
  // recovery codes, an application password, a sign-in ticket): no cache,
  // shared or private, may keep a copy.
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  /**
   * GET /api/v1/auth/password-policy
   * The password rules every new password must meet, so sign-up and account
   * screens can say them up front instead of copying them. Public: the rules
   * are shown on the sign-up screen anyway and reveal nothing about accounts.
   */
  router.get('/password-policy', (_req: Request, res: Response) => {
    ok(res, {
      minLength: 8,
      maxLength: 100,
      requiresLowercase: true,
      requiresUppercase: true,
      requiresNumber: true,
    });
  });

  /**
   * POST /api/v1/auth/login
   */
  router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
    const clientIp = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const rawIdentifier =
      req.body && typeof req.body === 'object' && typeof (req.body as { email?: unknown }).email === 'string'
        ? (req.body as { email: string }).email
        : undefined;
    if (!(await checkLoginRateLimit(clientIp, rawIdentifier))) {
      res.status(429).set('Retry-After', '900').json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many login attempts. Please try again in 15 minutes.',
          httpStatus: 429,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = LoginInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Please provide both email/username and password.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const user = await verifyCredentials(db, {
        identifier: parsed.data.email,
        password: parsed.data.password,
      });

      // Two-factor: no session until the authenticator code is verified. The login rate limit is NOT
      // reset here (only after the code is verified), and each account gets at most
      // MAX_TOTP_TICKETS code tickets per window (5 guesses each), so a known password does not allow
      // unlimited guessing of the 6-digit code from many IPs.
      if (await isTotpEnabled(db, user.id)) {
        if (await isTotpLocked(user.id)) throw totpLockedError();
        const { count } = await getSharedState().hit('totp-ticket', `user:${user.id}`, TOTP_TICKET_WINDOW_MS, Date.now());
        if (count > MAX_TOTP_TICKETS) {
          throw new AuthError('AUTH_RATE_LIMITED', 'Too many sign-in attempts for this account. Try again in 15 minutes.', 429);
        }
        res.status(200).json({
          success: true,
          data: { mfaRequired: true, mfaTicket: await issueLoginTicket(user.id) },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      // Correct password and no second factor: forget this account's failures, counted under
      // the username and the email address alike. The address's own counter stays (F5).
      await clearLoginFailures(user);
      await completeLogin(req, res, user, clientIp);
    } catch (err) {
      // For security plugins (e.g. blocking an IP after many failures); never the password.
      if (err instanceof AuthError) fireHook('wp_login_failed', { reason: err.code, ip: clientIp });
      // Who tried and why it failed; never the password.
      if (err instanceof AuthError) {
        await recordAudit(getDatabase(getDbPath()).db, {
          actorId: null,
          action: 'auth.login_failed',
          targetType: 'user',
          targetId: parsed.data.email.trim().toLowerCase().slice(0, 120),
          details: { reason: err.code, ip: clientIp, device: deviceOf(req) },
        });
      }
      if (err instanceof AuthError) {
        res.status(err.httpStatus).json({
          success: false,
          error: {
            code: err.code,
            message: err.message,
            httpStatus: err.httpStatus,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      next(err);
    }
  });

  /**
   * GET /api/v1/auth/me
   */
  router.get('/me', requireAuth(), (req: Request, res: Response) => {
    const user = req.userSession!.user;
    res.status(200).json({
      success: true,
      data: {
        user: {
          id: user.id,
          username: user.username,
          email: user.email,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          role: user.roleId,
          permissions: user.permissions,
        },
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/auth/me/permissions
   * My own effective permissions, grouped by area with plain descriptions
   * (the same list /me carries, explained).
   */
  router.get('/me/permissions', requireAuth(), async (req: Request, res: Response) => {
    const user = req.userSession!.user;
    const { db } = getDatabase(getDbPath());
    const { permissions: permissionsTable } = schemaFor(db);
    const rows = await execAll(db.select().from(permissionsTable));
    const descriptions = new Map(rows.map((r) => [r.id, r.description]));
    const list = Array.from(new Set(user.permissions)).sort();
    const groups: Record<string, string[]> = {};
    for (const id of list) {
      const area = id.split(':')[0] ?? id;
      (groups[area] ??= []).push(id);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: {
        userId: user.id,
        roleId: user.roleId,
        count: list.length,
        permissions: list,
        groups,
        items: list.map((id) => ({ id, description: descriptions.get(id) ?? '' })),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/auth/logout
   */
  // ---------------------------------------------------------------------------
  // Two-factor authentication (TOTP)
  // ---------------------------------------------------------------------------
  const totpLimiter = createRateLimiter({ name: 'totp', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  const fail = (res: Response, err: unknown, next: NextFunction) => {
    if (err instanceof AuthError) {
      res.status(err.httpStatus).json({
        success: false,
        error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    next(err);
  };
  const ok = (res: Response, data: unknown) =>
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });

  /**
   * Making, rotating or extending a credential that signs in without a
   * two-factor code waits until a listed role has enrolled, like creating
   * an application password already did. True when the answer was sent.
   */
  const refuseCredentialUntilMfa = async (req: Request, res: Response): Promise<boolean> => {
    if (!(await mustEnrolMfa(getDatabase(getDbPath()).db, req.userSession!.user))) return false;
    refuseUntilMfa(res);
    return true;
  };

  /** Second login step: ticket from POST /login + 6-digit code → session. */
  router.post('/login/totp', totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ mfaTicket: z.string().min(20).max(200), code: z.string().trim() }).strict().safeParse(req.body);
    if (!parsed.success) {
      fail(res, new AuthError('VALIDATION_ERROR', 'Enter the 6-digit code from your authenticator app.', 400), next);
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const { users } = schemaFor(db);
      // Correct password but wrong codes: tell the owner once per ticket, on the third wrong code, so a single typo
      // by the owner sends nothing (tickets per account are limited, so this cannot be used to flood the inbox).
      const onWrongCode = (id: string, attempt: number) => {
        if (attempt !== WRONG_CODE_NOTICE_AT) return;
        void execGet(db.select().from(users).where(eq(users.id, id)))
          .then((u) => {
            if (u) notifyCredentialChange(u, 'totp-wrong-code');
          })
          .catch(() => undefined);
      };
      const userId = await redeemLoginTicket(db, parsed.data.mfaTicket, parsed.data.code, Date.now(), onWrongCode);
      const user = await execGet(db.select().from(users).where(eq(users.id, userId)));
      if (!user || user.status !== 'active') {
        throw accountNotActiveError(user?.status);
      }
      // Fully signed in (password + code): now reset the login and code-ticket counters.
      const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
      await clearLoginLockout(user);
      await completeLogin(req, res, user, ip);
    } catch (err) {
      fail(res, err, next);
    }
  });

  router.get('/totp', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const userId = req.userSession!.user.id;
    const enabled = await isTotpEnabled(db, userId);
    const recoveryCodesRemaining = enabled ? await countRecoveryCodes(db, userId) : 0;
    const totpStatus = await getTotpStatus(db, userId);
    ok(res, {
      enabled,
      setupPending: totpStatus.setupPending,
      setupExpiresAt: totpStatus.setupExpiresAt,
      applicationPasswords: await countLiveApplicationPasswords(db, userId),
      pendingSetup: totpStatus.setupPending,
      recoveryCodesRemaining,
      // Warn before the last codes are used up, while making a new set is still easy.
      recoveryCodesLow: enabled && recoveryCodesRemaining <= 2,
    });
  });

  router.post('/totp/setup', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      await confirmCurrentPassword(req);
      const { db } = getDatabase(getDbPath());
      const settings = await getPublicSiteSettings().catch(() => null);
      ok(res, await beginTotpSetup(db, req.userSession!.user, settings?.siteTitle || 'Mayo'));
    } catch (err) {
      fail(res, err, next);
    }
  });

  router.post('/totp/enable', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = z.object({ code: z.string().trim(), endApplicationPasswords: z.boolean().optional() }).strict().parse(req.body);
      const code = parsed.code;
      const { db } = getDatabase(getDbPath());
      await enableTotp(db, req.userSession!.user.id, code);
      // A session stolen before 2FA was turned on must not outlive it: sign out everywhere else.
      const { sessions } = schemaFor(db);
      const current = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';
      await execRun(
        db.delete(sessions).where(and(eq(sessions.userId, req.userSession!.user.id), ne(sessions.id, hashSessionToken(current))))
      );
      // Application passwords sign in without a two-factor code. They are not
      // ended silently (integrations would break without warning): the owner
      // chooses, and what remains is flagged in the answer, the audit entry
      // and the security notice.
      const liveBefore = await countLiveApplicationPasswords(db, req.userSession!.user.id);
      const ended = parsed.endApplicationPasswords ? await endAllApplicationPasswords(db, req.userSession!.user.id) : 0;
      const remaining = parsed.endApplicationPasswords ? 0 : liveBefore;
      const warning =
        remaining > 0
          ? `${remaining} application password${remaining === 1 ? '' : 's'} can still sign in without a two-factor code. Review them in your account and end any you do not know.`
          : null;
      notifyCredentialChange(req.userSession!.user, 'totp-enabled', warning ?? undefined);
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'auth.totp_enabled',
        targetType: 'user',
        targetId: req.userSession!.user.id,
        details: { applicationPasswordsRemaining: remaining, applicationPasswordsEnded: ended },
      });
      ok(res, {
        enabled: true,
        recoveryCodes: await regenerateRecoveryCodes(db, req.userSession!.user.id),
        applicationPasswordsRemaining: remaining,
        applicationPasswordsEnded: ended,
        applicationPasswordWarning: warning,
      });
    } catch (err) {
      fail(res, err instanceof z.ZodError ? new AuthError('VALIDATION_ERROR', 'Enter the 6-digit code.', 400) : err, next);
    }
  });

  /** New set of recovery codes (old ones stop working). Needs the current password; shown once. */
  router.post('/totp/recovery-codes', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
      await confirmCurrentPassword(req);
      const { db } = getDatabase(getDbPath());
      const recoveryCodes = await regenerateRecoveryCodes(db, req.userSession!.user.id);
      notifyCredentialChange(req.userSession!.user, 'recovery-codes');
      ok(res, { recoveryCodes });
    } catch (err) {
      fail(res, err instanceof z.ZodError ? new AuthError('VALIDATION_ERROR', 'Enter your current password.', 400) : err, next);
    }
  });

  /** Turning 2FA off requires the current password. */
  router.post('/totp/disable', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      z.object({ password: z.string().min(1).max(200) }).strict().parse(req.body);
      await confirmCurrentPassword(req);
      const { db } = getDatabase(getDbPath());
      const was = await disableTotp(db, req.userSession!.user.id);
      if (was === 'none') {
        throw new AuthError('TOTP_NOT_ENABLED', 'Two-factor authentication is not on for this account.', 409);
      }
      // Cancelling an unfinished setup is not a security event; turning a
      // live second factor off is, and the owner is told.
      if (was === 'enabled') {
        notifyCredentialChange(req.userSession!.user, 'totp-disabled');
        await recordAudit(db, { actorId: req.userSession!.user.id, action: 'auth.totp_disabled', targetType: 'user', targetId: req.userSession!.user.id });
      }
      ok(res, { enabled: false });
    } catch (err) {
      fail(res, err instanceof z.ZodError ? new AuthError('VALIDATION_ERROR', 'Enter your current password.', 400) : err, next);
    }
  });

  // ---------------------------------------------------------------------------
  // Password reset (email link). Responses never reveal whether an account exists.
  // ---------------------------------------------------------------------------
  const resetLimiter = createRateLimiter({ name: 'password-reset', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });

  /** Check a candidate password against the policy; the password is never stored, logged or echoed. */
  const passwordCheckLimiter = createRateLimiter({ name: 'password-check', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  router.post('/password-check', passwordCheckLimiter, (req: Request, res: Response) => {
    const parsed = z.object({ password: z.string().max(500) }).strict().safeParse(req.body);
    res.setHeader('Cache-Control', 'private, no-store');
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Send a password to check.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const value = parsed.data.password;
    const issues: string[] = [];
    if (value.length < 8) issues.push('too_short');
    if (value.length > 100) issues.push('too_long');
    if (!/[a-z]/.test(value)) issues.push('needs_lowercase');
    if (!/[A-Z]/.test(value)) issues.push('needs_uppercase');
    if (!/[0-9]/.test(value)) issues.push('needs_number');
    ok(res, {
      valid: issues.length === 0,
      issues,
      policy: { minLength: 8, maxLength: 100, requiresLowercase: true, requiresUppercase: true, requiresNumber: true },
    });
  });

  router.post('/password-reset/request', resetLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ identifier: z.string().trim().min(1).max(254) }).strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Enter your email address or username.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const settings = await getPublicSiteSettings().catch(() => null);
      // After the answer: only real accounts send mail, so waiting for it would show (by time) which accounts exist.
      void requestPasswordReset(db, parsed.data.identifier, {
        siteUrl: getEnvConfig().SITE_URL,
        siteName: settings?.brandName || settings?.siteTitle || 'Mayo',
      }).catch((err) => authLogger.error({ err }, 'Password reset request failed'));
      res.status(200).json({
        success: true,
        data: {
          // The same words for every account. Without a mail setup nothing is sent, and saying so beats a silent wait.
          message: isEmailConfigured()
            ? 'If an account matches, we sent a password reset link. Check your email.'
            : 'This site cannot send email yet, so no reset link was sent. Ask the site administrator to reset your password, or on the server run: npm run cli -- user:reset-password <username> (or `mayo user:reset-password <username>` if Mayo was installed with npm -g)',
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/password-reset/confirm', resetLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z
      .object({ token: z.string().trim().min(20).max(200), newPassword: z.string().min(1).max(200) })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.path[0] === 'token'
        ? 'This link is not complete. Open the whole link from the email, or ask for a new one.'
        : plainValidationMessage(parsed.error.issues, 'Enter a new password.');
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const { userId, activated } = await confirmPasswordReset(db, parsed.data.token, parsed.data.newPassword);
      fireHook('password_reset', { userId });
      await recordAudit(db, { actorId: userId, action: 'auth.password_reset', targetType: 'user', targetId: userId });
      // The first password of an invited person: they go straight in. A second factor is never skipped.
      if (activated && !(await isTotpEnabled(db, userId))) {
        const { users } = schemaFor(db);
        const user = await execGet(db.select().from(users).where(eq(users.id, userId)));
        if (user) return await completeLogin(req, res, user, req.ip ?? req.socket.remoteAddress ?? 'unknown');
      }
      res.status(200).json({
        success: true,
        data: {
          message:
            'Your password was changed. Sign in with your new password.' +
            ' Your application passwords were ended too.' +
            ' Passkeys stay: check the list in your account and remove any you do not know.',
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', async (req: Request, res: Response) => {
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const cookieName = getSessionCookieName();
    const token = cookies?.[cookieName];

    if (token) {
      const { db } = getDatabase(getDbPath());
      // Never hand session tokens to plugins; expose who logged out instead.
      const session = await resolveSession(db, token);
      await revokeSession(db, token);
      if (session) {
        await recordAudit(db, { actorId: session.user.id, action: 'auth.logout', targetType: 'user', targetId: session.user.id });
      }
      void pluginEngine.hooks.emit('wp_logout', { userId: session?.user.id ?? null });
    }

    res.clearCookie(cookieName, { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie(req) });
    res.status(200).json({
      success: true,
      data: { message: 'Logged out successfully.' },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** Sign out everywhere, this device included (lost-device / incident response). Password first. */
  router.post('/logout-all', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      await confirmCurrentPassword(req);
      const { db } = getDatabase(getDbPath());
      const { sessions } = schemaFor(db);
      const userId = req.userSession!.user.id;
      const rows = (await listUserSessions(db, userId, '')).length;
      await execRun(db.delete(sessions).where(eq(sessions.userId, userId)));
      await recordAudit(db, { actorId: userId, action: 'auth.logout_all', targetType: 'user', targetId: userId, details: { revokedCount: rows } });
      res.clearCookie(getSessionCookieName(), { path: '/' });
      res.setHeader('Cache-Control', 'private, no-store');
      ok(res, { revokedCount: rows, message: 'Signed out everywhere. Sign in again to continue.' });
    } catch (err) {
      fail(res, err, next);
    }
  });

  const currentToken = (req: Request): string =>
    (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';

/** Counts of the signed-in person's sign-in methods (no secrets), for My account. */
  router.get('/security-summary', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { db } = getDatabase(getDbPath());
    const userId = req.userSession!.user.id;
    const [enabled, passkeyItems, appItems, sessionItems] = await Promise.all([
      isTotpEnabled(db, userId),
      listUserPasskeys(db, userId),
      listApplicationPasswords(db, userId),
      listUserSessions(db, userId, currentToken(req)),
    ]);
    const now = Date.now();
    const live = appItems.filter((row) => row.expiresAt === null || Date.parse(row.expiresAt) > now).length;
    ok(res, {
      twoFactorEnabled: enabled,
      recoveryCodesRemaining: enabled ? await countRecoveryCodes(db, userId) : 0,
      passkeys: passkeyItems.length,
      applicationPasswords: {
        total: appItems.length,
        live,
        expired: appItems.length - live,
        neverUsed: appItems.filter((row) => !row.lastUsedAt).length,
      },
      sessions: sessionItems.length,
    });
  });

  /** Active sessions for the signed-in user. */
  router.get('/sessions', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { db } = getDatabase(getDbPath());
    const { items, pagination } = paginate(await listUserSessions(db, req.userSession!.user.id, currentToken(req)), params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({ success: true, data: items, meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination } });
  });

  /**
   * The signed-in person's own recent sign-ins and failed attempts, newest
   * first. ?limit=1-100 (default 20), ?result=all|success|failed.
   * Failed attempts are recorded under the typed identifier, so both the
   * email and the username are looked up and de-duplicated.
   */
  router.get('/login-history', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response, next: NextFunction) => {
    const limitRaw = req.query.limit === undefined ? '20' : String(req.query.limit);
    const limit = Number(limitRaw);
    const result = req.query.result === undefined ? 'all' : String(req.query.result);
    if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > 100 || !['all', 'success', 'failed'].includes(result)) {
      return fail(res, new AuthError('VALIDATION_ERROR', 'Use limit between 1 and 100 and result all, success or failed.', 400), next);
    }
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const identifiers = [...new Set([user.email, user.username].map((v) => v.trim().toLowerCase().slice(0, 120)))];
    const [good, ...badLists] = await Promise.all([
      result === 'failed' ? Promise.resolve([]) : listAudit(db, { actorId: user.id, action: 'auth.login', newest: true, limit }),
      ...(result === 'success'
        ? []
        : identifiers.map((targetId) => listAudit(db, { action: 'auth.login_failed', targetId, newest: true, limit }))),
    ]);
    const seen = new Set<number>();
    const bad = badLists.flat().filter((e) => (seen.has(e.seq) ? false : (seen.add(e.seq), true)));
    const items = [...good.map((e) => ({ e, ok: true })), ...bad.map((e) => ({ e, ok: false }))]
      .sort((a, b) => b.e.seq - a.e.seq)
      .slice(0, limit)
      .map(({ e, ok: success }) => {
        const d = (e.details ?? {}) as { ip?: unknown; device?: unknown };
        return {
          at: e.at,
          ok: success,
          ip: typeof d.ip === 'string' ? truncateIp(d.ip) : null,
          device: typeof d.device === 'string' ? d.device : null,
        };
      });
    ok(res, items);
  });

  /** Download everything the site holds about the signed-in person (never secrets). */
  router.get('/export', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const data = await exportPersonalData(db, user.email, user.id);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="personal-data.json"');
    ok(res, data);
  });


  /**
   * GET /api/v1/auth/security-events?limit=1-100
   * The signed-in person's own recent security events: sign-ins, credential
   * changes and admin actions on their account. Safe fields only; an
   * application password can read its owner's events like the sign-in history.
   */
  router.get('/security-events', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response, next: NextFunction) => {
    const limitRaw = req.query.limit === undefined ? 20 : Number(req.query.limit);
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
      return fail(res, new AuthError('VALIDATION_ERROR', 'Use limit 1-100.', 400), next);
    }
    const { db } = getDatabase(getDbPath());
    const user = req.userSession!.user;
    const fetchLimit = Math.min(500, limitRaw * 5);
    const [mine, onMe] = await Promise.all([
      listAudit(db, { actorId: user.id, newest: true, limit: fetchLimit }),
      listAudit(db, { targetId: user.id, newest: true, limit: fetchLimit }),
    ]);
    const prefixes = ['auth.', 'account.', 'app_password.', 'api_token.', 'passkey.', 'user.'];
    const seen = new Set<number>();
    const items = [...mine, ...onMe]
      .filter((e) => prefixes.some((prefix) => e.action.startsWith(prefix)))
      .filter((e) => !seen.has(e.seq) && seen.add(e.seq))
      .sort((a, b) => b.seq - a.seq)
      .slice(0, limitRaw)
      .map((e) => {
        const d = (e.details ?? {}) as Record<string, unknown>;
        const details: Record<string, unknown> = {};
        if (typeof d.ip === 'string') details.ip = truncateIp(d.ip);
        for (const key of ['device', 'method', 'reason', 'action']) if (typeof d[key] === 'string') details[key] = d[key];
        if (Array.isArray(d.fields)) details.fields = d.fields.filter((f) => typeof f === 'string');
        for (const [key, value] of Object.entries(d)) if (key.endsWith('Count') && typeof value === 'number') details[key] = value;
        return { at: e.at, action: e.action, byAdmin: e.actorId !== null && e.actorId !== user.id, targetType: e.targetType, details };
      });
    ok(res, { items });
  });

  /** Sign out every other session. */
  router.delete('/sessions', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const revokedCount = await revokeOtherSessions(db, req.userSession!.user.id, currentToken(req));
    ok(res, { revoked: true, revokedCount });
  });

  /** Clear my own expired session rows (the list hides them; this removes them). */
  router.delete('/sessions/expired', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { sessions } = schemaFor(db);
    const rows = await execAll(
      db.select({ id: sessions.id, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.userId, req.userSession!.user.id)),
    );
    const now = Date.now();
    const expired = rows.filter((r) => !(Date.parse(r.expiresAt) > now));
    for (const row of expired) {
      await execRun(db.delete(sessions).where(and(eq(sessions.id, row.id), eq(sessions.userId, req.userSession!.user.id))));
    }
    res.setHeader('Cache-Control', 'private, no-store');
    ok(res, { removed: expired.length });
  });

  /** Sign out one other session by its public id. */
  router.delete('/sessions/:id', requireAuth(), signedInOnly, async (req: Request, res: Response, next: NextFunction) => {
    const { db } = getDatabase(getDbPath());
    const removed = await revokeUserSession(db, req.userSession!.user.id, String(req.params.id), currentToken(req));
    if (!removed) return fail(res, new AuthError('NOT_FOUND', 'Session not found.', 404), next);
    ok(res, { revoked: true });
  });

  /**
   * GET /api/v1/auth/app-passwords
   */
  router.get('/app-passwords', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const withinRaw = typeof req.query.withinDays === 'string' ? req.query.withinDays : '';
    const withinDays = withinRaw === '' ? 30 : Number(withinRaw);
    if ((state && !['live', 'expired', 'never-used', 'expiring'].includes(state)) ||
        (withinRaw !== '' && (!Number.isInteger(withinDays) || withinDays < 1 || withinDays > 365))) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'state must be live, expired, never-used or expiring; withinDays must be 1-365.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const now = Date.now();
    const filtered = (await listApplicationPasswords(db, req.userSession!.user.id))
      .map((item) => ({ ...item, state: item.expiresAt && !(Date.parse(item.expiresAt) > now) ? 'expired' : 'live' }))
      .filter((item) => {
        if (state === 'live') return item.state === 'live';
        if (state === 'expired') return item.state === 'expired';
        if (state === 'never-used') return !item.lastUsedAt;
        if (state === 'expiring') return item.state === 'live' && item.expiresAt !== null && Date.parse(item.expiresAt) <= now + withinDays * 24 * 60 * 60 * 1000;
        return true;
      });
    const { items, pagination } = paginate(filtered, params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({
      success: true,
      data: items,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
    });
  });

  /** One of your own application passwords (never the token itself). */
  router.get('/app-passwords/:id', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { applicationPasswords } = schemaFor(db);
    const row = await execGet(
      db.select({ id: applicationPasswords.id, name: applicationPasswords.name, expiresAt: applicationPasswords.expiresAt, lastUsedAt: applicationPasswords.lastUsedAt, createdAt: applicationPasswords.createdAt })
        .from(applicationPasswords)
        .where(and(eq(applicationPasswords.id, String(req.params.id)), eq(applicationPasswords.userId, req.userSession!.user.id)))
    );
    if (!row) {
      res.status(404).json({ success: false, error: { code: 'APP_PASSWORD_NOT_FOUND', message: 'Application password not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    ok(res, { ...row, state: row.expiresAt && !(Date.parse(row.expiresAt) > Date.now()) ? 'expired' : 'live' });
  });

  /**
   * POST /api/v1/auth/app-passwords
   */
  router.post('/app-passwords', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await refuseCredentialUntilMfa(req, res)) return;
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(1).max(100),
      password: z.string().optional(),
      // Optional expiry in days (1-3650); omitted = never expires, as before.
      expiresInDays: z.number().int().min(1).max(3650).optional(),
      scopes: z.array(z.string().trim().min(1).max(100)).min(1).max(64).optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Application password name is required.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    let scopes: string[] | undefined;
    if (parsed.data.scopes !== undefined) {
      const checked = validateScopes(parsed.data.scopes, req.userSession!.user);
      if ('error' in checked) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: checked.error, httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      scopes = checked.scopes;
    }
    const { db } = getDatabase(getDbPath());
    // Same name twice is allowed (two devices can share a label), but say so:
    // revoking "the Phone one" later is guesswork when names collide.
    const duplicateName = await hasLiveApplicationPasswordWithName(db, req.userSession!.user.id, parsed.data.name);
    const created = await createApplicationPassword(db, req.userSession!.user.id, parsed.data.name, {
      expiresInDays: parsed.data.expiresInDays,
      scopes: scopes ?? null,
    });
    notifyCredentialChange(req.userSession!.user, 'app-password', parsed.data.name);
    res.status(201).json({
      success: true,
      data: {
        ...created,
        duplicateName,
        ...(duplicateName
          ? { warning: 'You already have a live application password with this name. Both work; give them different names if you may need to revoke one.' }
          : {}),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** DELETE /api/v1/auth/app-passwords/expired — clear your own expired ones in one go. */
  router.delete('/app-passwords/expired', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const deleted = await deleteExpiredApplicationPasswords(db, req.userSession!.user.id);
    if (deleted) await recordAudit(db, { actorId: req.userSession!.user.id, action: 'app_password.expired_cleared', targetType: 'user', targetId: req.userSession!.user.id, details: { deleted } });
    res.status(200).json({ success: true, data: { deleted }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/auth/app-passwords/:id/rotate
   * New token for the same application password; the old one dies at once.
   * Current password required, signed-in browser only, shown once.
   */
  router.post('/app-passwords/:id/rotate', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await refuseCredentialUntilMfa(req, res)) return;
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const { db } = getDatabase(getDbPath());
    const existingCred = (await listApplicationPasswords(db, req.userSession!.user.id)).find((c) => c.id === String(req.params.id));
    if (existingCred?.expiresAt && Date.parse(existingCred.expiresAt) <= Date.now()) return fail(res, new AuthError('CREDENTIAL_EXPIRED', 'This application password has expired. Create a new one instead of rotating it.', 409), next);
    const rotated = await rotateApplicationPassword(db, req.userSession!.user.id, String(req.params.id));
    if (rotated === null) return fail(res, new AuthError('NOT_FOUND', 'Application password not found.', 404), next);
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'app_password.rotated', targetType: 'user', targetId: req.userSession!.user.id, details: { name: rotated.name } });
    notifyCredentialChange(req.userSession!.user, 'app-password', rotated.name);
    res.setHeader('Cache-Control', 'private, no-store');
    ok(res, { ...rotated, rotated: true });
  });

  /**
   * POST /api/v1/auth/app-passwords/:id/extend { password, days }
   * Pushes a live expiry later without changing the token, so a working
   * integration does not break. Signed-in browser only, current
   * password required. No-expiry and expired passwords answer 409:
   * the first needs nothing, the second must be made again.
   */
  router.post('/app-passwords/:id/extend', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({
      password: z.string().min(1).max(200),
      days: z.number().int().min(1).max(3650),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give your current password and days from 1 to 3650.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (await refuseCredentialUntilMfa(req, res)) return;
    try {
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const { db } = getDatabase(getDbPath());
    const result = await extendApplicationPassword(db, req.userSession!.user.id, String(req.params.id), parsed.data.days);
    if (!result.ok) {
      const map = {
        NOT_FOUND: [404, 'APP_PASSWORD_NOT_FOUND', 'Application password not found.'],
        NO_EXPIRY: [409, 'APP_PASSWORD_NO_EXPIRY', 'This application password never expires, so there is nothing to extend.'],
        EXPIRED: [409, 'APP_PASSWORD_EXPIRED', 'This application password has expired. Create a new one instead.'],
        TOO_FAR: [400, 'VALIDATION_ERROR', 'That would push the expiry more than 3650 days from now.'],
      } as const;
      const [status, code, message] = map[result.code];
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'app_password.extended', targetType: 'user', targetId: req.userSession!.user.id, details: { name: result.name, days: parsed.data.days, expiresAt: result.expiresAt } });
    notifyCredentialChange(req.userSession!.user, 'app-password', result.name);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: { id: result.id, name: result.name, expiresAt: result.expiresAt, extended: true },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/auth/app-passwords/:id
   */
/** Rename one of your own application passwords; the token keeps working. */
  router.patch('/app-passwords/:id', requireAuth(), signedInOnly, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give the application password a name.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const renamed = await renameApplicationPassword(db, req.userSession!.user.id, String(req.params.id), parsed.data.name);
    if (!renamed) return fail(res, new AuthError('NOT_FOUND', 'Application password not found.', 404), next);
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'app_password.renamed', targetType: 'user', targetId: req.userSession!.user.id, details: { name: renamed.name } });
    ok(res, {
      ...renamed,
      ...(renamed.duplicateName
        ? { warning: 'Another live application password already uses this name. Both still work; different names make revoking one unambiguous.' }
        : {}),
    });
  });

  router.delete('/app-passwords/:id', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    if (!(await revokeApplicationPassword(db, req.userSession!.user.id, String(req.params.id)))) {
      res.status(404).json({ success: false, error: { code: 'APP_PASSWORD_NOT_FOUND', message: 'Application password not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    res.status(200).json({
      success: true,
      data: { revoked: true },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** Rotate an application password or API token: old secret dies at once. */
  const rotateCredential = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await refuseCredentialUntilMfa(req, res)) return;
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const { db } = getDatabase(getDbPath());
    const rotated = await rotateApplicationPassword(db, req.userSession!.user.id, String(req.params.id));
    if (!rotated) return fail(res, new AuthError('NOT_FOUND', 'Credential not found.', 404), next);
    notifyCredentialChange(req.userSession!.user, 'app-password', rotated.name);
    res.status(200).json({ success: true, data: rotated, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  };
  /** POST /api/v1/auth/api-tokens/:id/rotate — rotate a scoped token. */
  router.post('/api-tokens/:id/rotate', requireAuth(), signedInOnly, totpLimiter, rotateCredential);

  /** Scoped Bearer API tokens (mayo_pat_…): scopes required, 90-day default expiry, max 365. */
  router.get('/api-tokens', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const items = (await listApplicationPasswords(db, req.userSession!.user.id)).filter((i) => i.kind === 'bearer').slice(0, 500);
    res.status(200).json({ success: true, data: items, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });
  router.post('/api-tokens', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (await refuseCredentialUntilMfa(req, res)) return;
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(1).max(100),
      password: z.string().min(1).max(200),
      scopes: z.array(z.string().trim().min(1).max(100)).min(1).max(64),
      expiresInDays: z.number().int().min(1).max(365).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'A name and at least one scope are required; expiry is 1-365 days.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const checked = validateScopes(parsed.data.scopes, req.userSession!.user);
    if ('error' in checked) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: checked.error, httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const created = await createApplicationPassword(db, req.userSession!.user.id, parsed.data.name, {
      kind: 'bearer',
      scopes: checked.scopes,
      expiresInDays: parsed.data.expiresInDays,
    });
    notifyCredentialChange(req.userSession!.user, 'app-password', parsed.data.name);
    res.status(201).json({ success: true, data: created, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });
  router.delete('/api-tokens/:id', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    await revokeApplicationPassword(db, req.userSession!.user.id, String(req.params.id));
    res.status(200).json({ success: true, data: { revoked: true }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * Passkeys (WebAuthn) endpoints
   */
  router.get('/passkeys', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const params = pageParams(req.query as Record<string, unknown>, { limit: 500 });
    if (!params) return sendError(res, 400, 'VALIDATION_ERROR', 'page and limit must be positive whole numbers (limit is capped at 500).');
    const { items, pagination } = paginate(await listUserPasskeys(db, req.userSession!.user.id), params);
    setPaginationLinks(req, res, pagination);
    res.status(200).json({
      success: true,
      data: items,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION, pagination },
    });
  });

  /** One of your own passkeys (name and dates only; no credential id or counter). */
  router.get('/passkeys/:id', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { passkeys } = schemaFor(db);
    const row = await execGet(
      db.select({ id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt })
        .from(passkeys)
        .where(and(eq(passkeys.id, String(req.params.id)), eq(passkeys.userId, req.userSession!.user.id)))
    );
    if (!row) {
      res.status(404).json({ success: false, error: { code: 'PASSKEY_NOT_FOUND', message: 'Passkey not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    ok(res, row);
  });

  router.post('/passkeys/register/options', requireAuth(), signedInOnly, totpLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      await confirmCurrentPassword(req);
    } catch (err) {
      fail(res, err, next);
      return;
    }
    const u = req.userSession!.user;
    const challenge = await createPasskeyChallenge(u.id);
    res.status(200).json({
      success: true,
      data: {
        challenge,
        rp: { name: 'Mayo', id: getPasskeyRelyingParty().rpId },
        user: {
          id: Buffer.from(u.id).toString('base64url'),
          name: u.username,
          displayName: u.displayName,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -8 },
          { type: 'public-key', alg: -257 },
        ],
        // Sign-in asks for no name first, so the key must be stored on the device (discoverable).
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: getPasskeyUserVerification() },
        attestation: 'none',
        timeout: 60000,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post('/passkeys/register/verify', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const schema = z
      .object({
        name: z.string().trim().min(1).max(100),
        clientDataJSON: z.string().min(1).max(4096).regex(/^[A-Za-z0-9_-]+$/),
        attestationObject: z.string().min(1).max(65536).regex(/^[A-Za-z0-9_-]+$/),
      })
      .strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: plainValidationMessage(parsed.error.issues, 'Invalid passkey payload.'), httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const created = await registerPasskeyCredential(db, {
        userId: req.userSession!.user.id,
        name: parsed.data.name,
        clientDataJSON: parsed.data.clientDataJSON,
        attestationObject: parsed.data.attestationObject,
      });
      notifyCredentialChange(req.userSession!.user, 'passkey', parsed.data.name);
      res.status(201).json({
        success: true,
        data: created,
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_PASSKEY', message: 'Invalid passkey registration.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    }
  });

  /** Rename one of the caller's own passkeys; names stay unique per person (any letter case). */
  router.patch('/passkeys/:id', requireAuth(), signedInOnly, async (req: Request, res: Response, next: NextFunction) => {
    const parsed = z.object({ name: z.string().trim().min(1).max(100) }).strict().safeParse(req.body);
    if (!parsed.success) {
      fail(res, new AuthError('VALIDATION_ERROR', 'Enter a passkey name.', 400), next);
      return;
    }
    try {
      const { db } = getDatabase(getDbPath());
      const renamed = await renamePasskey(db, req.userSession!.user.id, String(req.params.id), parsed.data.name);
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'passkey.renamed',
        targetType: 'user',
        targetId: req.userSession!.user.id,
        details: { name: renamed.name },
      });
      ok(res, renamed);
    } catch (err) {
      fail(res, err, next);
    }
  });

  router.delete('/passkeys/:id', requireAuth(), signedInOnly, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    if (!(await deletePasskey(db, req.userSession!.user.id, String(req.params.id)))) {
      res.status(404).json({ success: false, error: { code: 'PASSKEY_NOT_FOUND', message: 'Passkey not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    res.status(200).json({
      success: true,
      data: { deleted: true },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  const passkeyLimiter = createRateLimiter({ name: 'passkeys', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 });
  router.post('/passkeys/login/options', passkeyLimiter, async (req: Request, res: Response) => {
    const challenge = await createPasskeyChallenge();
    res.status(200).json({
      success: true,
      data: {
        challenge,
        rpId: getPasskeyRelyingParty().rpId,
        userVerification: getPasskeyUserVerification(),
        timeout: 60000,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.post('/passkeys/login/verify', passkeyLimiter, async (req: Request, res: Response) => {
    const schema = z
      .object({
        credentialId: z.string().min(1).max(1024),
        clientDataJSON: z.string().min(1).max(4096),
        authenticatorData: z.string().min(1).max(4096),
        signature: z.string().min(1).max(4096),
      })
      .strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid passkey assertion.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const session = await verifyPasskeyLogin(db, {
        ...parsed.data,
        ipAddress: req.ip ?? req.socket.remoteAddress ?? 'unknown',
        userAgent: req.get('user-agent'),
      });

      // A passkey sign-in proves the owner just like a password does: forget
      // the password failures, or the account stays locked for password sign-in.
      await clearLoginFailures(session.user);
      res.cookie(getSessionCookieName(), session.sessionId, {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie(req),
        maxAge: getSessionTtlMs(),
        path: '/',
      });

      await recordAudit(db, { actorId: session.user.id, action: 'auth.login', targetType: 'user', targetId: session.user.id, details: { ip: req.ip ?? req.socket.remoteAddress ?? 'unknown', device: deviceOf(req), method: 'passkey' } });
      void pluginEngine.hooks.emit('wp_login', {
        userId: session.user.id,
        username: session.user.username,
        method: 'passkey',
      });

      res.status(200).json({
        success: true,
        data: {
          user: {
            id: session.user.id,
            username: session.user.username,
            email: session.user.email,
            displayName: session.user.displayName,
            avatarUrl: session.user.avatarUrl,
            role: session.user.roleId,
            permissions: session.user.permissions,
          },
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      res.status(401).json({
        success: false,
        error: { code: 'PASSKEY_AUTH_FAILED', message: 'Passkey verification failed.', httpStatus: 401 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    }
  });

  const RegisterSchema = z.object({
    username: z
      .string()
      .trim()
      .min(3, 'Username must be at least 3 characters')
      .max(30)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
    email: z.string().trim().max(254).email('Valid email address is required'),
    displayName: z.string().trim().min(1, 'Display name is required').max(100),
    password: NewPasswordSchema,
    _hp: z.string().optional(),
  }).strict();

  /**
   * POST /api/v1/auth/register
   * Public member registration (when registration_open = 'true'). Assigns 'subscriber' role.
   */
  router.post(
    '/register',
    createRateLimiter({ name: 'register', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }),
    async (req: Request, res: Response) => {
      const { db } = getDatabase(getDbPath());
      const { siteSettings, users } = schemaFor(db);
      const regSetting = await execGet(
        db.select().from(siteSettings).where(eq(siteSettings.key, 'registration_open'))
      );
      // The same words for every sign-up. Without a mail setup no link can arrive, and saying so beats a silent wait.
      const signUpMessage = isEmailConfigured()
        ? 'Check your email to verify your account.'
        : 'Thank you. The site owner has to approve your account before you can sign in.';
      // Honeypot check: bots filling _hp get a silent 200 without creating a user.
      if (typeof req.body?._hp === 'string' && req.body._hp.trim().length > 0) {
        res.status(200).json({
          success: true,
          data: { message: signUpMessage },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const parsed = RegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: plainValidationMessage(parsed.error.issues, 'Invalid registration details.'),
            details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (regSetting?.value !== 'true') {
        res.status(403).json({
          success: false,
          error: {
            code: 'REGISTRATION_CLOSED',
            message: 'Public registration is currently closed.',
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      // Same answer whether or not the email/username is taken, so sign-up cannot probe accounts.
      const accepted = () =>
        res.status(201).json({
          success: true,
          data: { message: signUpMessage },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
      const normalizedEmail = parsed.data.email.toLowerCase();
      const nowIso = new Date().toISOString();
      // Hash up front so every branch costs about the same.
      let passwordHash = await hashPassword(parsed.data.password);
      const sameEmail = await execGet(db.select().from(users).where(sql`lower(${users.email}) = ${normalizedEmail}`));
      const sameUsername = await execGet(
        db.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = ${parsed.data.username.toLowerCase()}`)
      );
      // A never-verified sign-up older than 24h no longer holds the email: the new sign-up takes it over.
      // Only subscriber rows: an admin invite (also pending) keeps its role and is never repurposed.
      const stale =
        sameEmail?.status === 'pending' &&
        sameEmail.roleId === 'subscriber' &&
        Date.now() - new Date(sameEmail.createdAt).getTime() > 24 * 60 * 60 * 1000;
      // A reserved name (support, official…) gets the same silent answer as
      // a taken one, and no account: a member must not pose as the site team.
      if (
        isReservedUsername(parsed.data.username) ||
        (sameEmail && !stale) ||
        (sameUsername && sameUsername.id !== sameEmail?.id)
      ) {
        accepted();
        return;
      }

      // Answer before the writes, exactly like the taken/reserved branch above: doing the
      // insert, audit row and token first made a new address measurably slower than a taken
      // one, which showed which addresses are registered. The writes still run in order in
      // the background, so the mailed link is only sent after its token row is stored; if
      // they fail, the address can simply sign up again.
      accepted();
      void (async () => {
        // A takeover keeps no password chosen by the sign-up: whoever opens the mailed link sets a new one.
        if (sameEmail) passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
        const id = sameEmail?.id ?? randomUUID();
        const fields = {
          username: parsed.data.username,
          passwordHash,
          displayName: parsed.data.displayName,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        await execRun(
          sameEmail
            ? db.update(users).set(fields).where(eq(users.id, id))
            : db.insert(users).values({ id, email: normalizedEmail, roleId: 'subscriber', status: 'pending', ...fields })
        );

        void pluginEngine.hooks.emit('user_register', {
          userId: id,
          username: parsed.data.username,
          email: normalizedEmail,
          roleId: 'subscriber',
        });
        await recordAudit(db, { actorId: null, action: 'user.registered', targetType: 'user', targetId: id, details: { username: parsed.data.username } });

        const siteTitle = (
          await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'brand_name')))
        )?.value ?? (
          await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title')))
        )?.value;
        // Issues a fresh token and voids any earlier one for this account, then mails it.
        await (sameEmail
          ? createInvite(db, { id, email: normalizedEmail, displayName: parsed.data.displayName }, { siteUrl: getEnvConfig().SITE_URL, siteName: siteTitle, signup: true, backgroundMail: true })
          : sendEmailVerification(db, { id, email: normalizedEmail, displayName: parsed.data.displayName }, { siteUrl: getEnvConfig().SITE_URL, siteName: siteTitle, backgroundMail: true })
        ).catch((err: unknown) => authLogger.error({ err }, 'Sending a verification email failed'));
      })().catch((err: unknown) => authLogger.error({ err }, 'Creating a registered account failed'));
    }
  );

  /**
   * POST /api/v1/auth/verify-email
   * Activates a pending member account using the emailed verification token.
   */
  // A mailed-link token, like password reset: guessing it is rate limited per address.
  router.post('/verify-email', createRateLimiter({ name: 'verify-email', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response, next: NextFunction) => {
    const parsedBody = z.object({ token: z.string().trim().min(1).max(500) }).strict().safeParse(req.body);
    const token = parsedBody.success ? parsedBody.data.token : '';
    if (!token) {
      res.status(400).json({
        success: false,
        error: { code: 'MISSING_TOKEN', message: 'A valid verification token is required.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    try {
      const { db } = getDatabase(getDbPath());
      const { userId, newEmail } = await verifyEmailToken(db, token);
      await recordAudit(db, { actorId: userId, action: 'auth.email_verified', targetType: 'user', targetId: userId, details: { emailChanged: Boolean(newEmail) } });
      res.status(200).json({
        success: true,
        data: { message: newEmail ? `Your email is now ${newEmail}.` : 'Email verified. You can now sign in.' },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.httpStatus).json({
          success: false,
          error: { code: err.code, message: err.message, httpStatus: err.httpStatus },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      next(err);
    }
  });

  /**
   * POST /api/v1/auth/email
   * Changes the caller's own email: password first, then a link sent to the new address.
   */
  const emailChangeLimiter = createRateLimiter({ name: 'email-change', max: () => Math.min(10, getEnvConfig().PUBLIC_RATE_LIMIT_MAX), windowMs: 60_000 });
  router.post('/email', requireAuth(), signedInOnly, emailChangeLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = z.object({ email: z.string().trim().max(254).email(), password: z.string().max(200).optional() }).strict().safeParse(req.body);
      if (!parsed.success) throw new AuthError('VALIDATION_ERROR', 'Enter a valid email address.', 400);
      await confirmCurrentPassword(req);
      const { db } = getDatabase(getDbPath());
      const { users } = schemaFor(db);
      const { user } = req.userSession!;
      const email = parsed.data.email.toLowerCase();
      if (email === user.email) throw new AuthError('EMAIL_UNCHANGED', 'This is already your email address.', 400);
      if (!isEmailConfigured()) {
        // Without email nothing can be verified. Only the owner may change it directly, or a new site could never correct it.
        if (user.roleId !== 'super-admin') throw new AuthError('EMAIL_NOT_CONFIGURED', 'This site cannot send email yet. Ask a site administrator to change your email.', 409);
        await changeEmail(db, user.id, email);
        ok(res, { changed: true, message: `Your email is now ${email}.` });
        return;
      }
      // The same answer when the address is taken, so nobody can look up who has an account.
      if (!(await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`)))) {
        const settings = await getPublicSiteSettings().catch(() => null);
        await requestEmailChange(db, user, email, { siteUrl: getEnvConfig().SITE_URL, siteName: settings?.brandName || settings?.siteTitle || 'Mayo' });
      }
      ok(res, { changed: false, message: `We sent a link to ${email}. Your email changes when you open it.` });
    } catch (err) {
      fail(res, err, next);
    }
  });


  /**
   * GET/DELETE /api/v1/auth/email/pending
   * A signed-in active account can see that an email change is waiting and
   * cancel it (the mailed link dies). Pending sign-ups are excluded: their
   * verification link is how they activate, not an email change.
   */
  router.get('/email/pending', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { passwordResetTokens, users } = schemaFor(db);
    const user = req.userSession!.user;
    const account = await execGet(db.select({ status: users.status }).from(users).where(eq(users.id, user.id)));
    if (account?.status !== 'active') { ok(res, { pending: false, expiresAt: null }); return; }
    const rows = await execAll(db.select({ expiresAt: passwordResetTokens.expiresAt }).from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user.id), eq(passwordResetTokens.purpose, 'email_verification'), isNull(passwordResetTokens.usedAt))));
    const live = rows.map((r) => r.expiresAt).filter((e) => new Date(e).getTime() > Date.now()).sort();
    ok(res, { pending: live.length > 0, expiresAt: live[live.length - 1] ?? null });
  });

  router.delete('/email/pending', requireAuth(), signedInOnly, async (req: Request, res: Response, next: NextFunction) => {
    const { db } = getDatabase(getDbPath());
    const { passwordResetTokens, users } = schemaFor(db);
    const user = req.userSession!.user;
    const account = await execGet(db.select({ status: users.status }).from(users).where(eq(users.id, user.id)));
    if (account?.status !== 'active') return fail(res, new AuthError('ACCOUNT_PENDING', 'Finish activating your account first.', 409), next);
    const rows = await execAll(db.select({ id: passwordResetTokens.id }).from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user.id), eq(passwordResetTokens.purpose, 'email_verification'), isNull(passwordResetTokens.usedAt))));
    if (rows.length > 0) {
      await execRun(db.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, user.id), eq(passwordResetTokens.purpose, 'email_verification'), isNull(passwordResetTokens.usedAt))));
      await recordAudit(db, { actorId: user.id, action: 'account.email_change_cancelled', targetType: 'user', targetId: user.id });
    }
    ok(res, { cancelled: rows.length });
  });

  /**
   * POST /api/v1/auth/resend-verification { email }
   * Fresh verification link for a pending self sign-up. The answer is the
   * same for unknown, active and invited addresses, and the mail is sent
   * after answering, so this cannot be used to probe accounts.
   */
  router.post('/resend-verification', createRateLimiter({ name: 'resend-verification', max: () => getEnvConfig().PUBLIC_RATE_LIMIT_MAX, windowMs: 60_000 }), async (req: Request, res: Response) => {
    const parsed = z.object({ email: z.string().trim().max(254).email() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email address.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const { users, siteSettings } = schemaFor(db);
    const email = parsed.data.email.toLowerCase();
    const user = await execGet(db.select().from(users).where(sql`lower(${users.email}) = ${email}`));
    if (user && user.status === 'pending' && user.roleId === 'subscriber') {
      void (async () => {
        const siteTitle = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;
        await sendEmailVerification(db, { id: user.id, email: user.email, displayName: user.displayName }, { siteUrl: getEnvConfig().SITE_URL, siteName: siteTitle });
      })().catch((err: unknown) => authLogger.error({ err }, 'Resending a verification email failed'));
    }
    ok(res, { message: 'If that address is waiting to be verified, we sent a fresh link. Check your email.' });
  });

  const UpdateProfileSchema = z.object({
    displayName: z.string().trim().min(1).max(100).optional(),
    currentPassword: z.string().max(200).optional(),
    newPassword: NewPasswordSchema.optional(),
    /** Also end the application passwords of this account (offered next to the new password). */
    endApplicationPasswords: z.boolean().optional(),
    avatarUrl: z.string().trim().max(2000).nullable().optional(),
  }).strict();

  /**
   * PATCH /api/v1/auth/profile
   * Allows a signed-in user to update their own display name and/or password.
   */
  // Guessing the current password through this route is limited like the other password checks.
  const profileLimiter = createRateLimiter({ name: 'profile-password', max: () => Math.min(10, getEnvConfig().PUBLIC_RATE_LIMIT_MAX), windowMs: 60_000 });
  router.patch('/profile', requireAuth(), scopedCredentialRefused, async (req: Request, res: Response, next: NextFunction) => {
    // The password changes (and ending every application password happens)
    // from a signed-in browser only, never with an application password.
    if (
      req.body &&
      typeof req.body === 'object' &&
      ('newPassword' in req.body || (req.body as { endApplicationPasswords?: unknown }).endApplicationPasswords === true)
    ) {
      signedInOnly(req, res, () => profileLimiter(req, res, next));
      return;
    }
    if (req.body && typeof req.body === 'object' && 'avatarUrl' in req.body) {
      signedInOnly(req, res, next);
      return;
    }
    next();
  }, async (req: Request, res: Response) => {
    const parsed = UpdateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid profile update.'),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (parsed.data.displayName === undefined && parsed.data.newPassword === undefined && parsed.data.avatarUrl === undefined && !parsed.data.endApplicationPasswords) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Nothing to update: give a display name or a new password.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const { users } = schemaFor(db);
    const userId = req.userSession!.user.id;
    const existing = await execGet(db.select().from(users).where(eq(users.id, userId)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const updates: Partial<typeof users.$inferInsert> = { updatedAt: new Date().toISOString() };
    if (parsed.data.displayName !== undefined) {
      updates.displayName = parsed.data.displayName;
    }
    if (parsed.data.avatarUrl !== undefined) {
      const avatar = parsed.data.avatarUrl;
      const safeAvatar = avatar === null || avatar === '' || (avatar.startsWith('/') && !avatar.startsWith('//')) || /^https:\/\/\S+$/i.test(avatar);
      if (!safeAvatar) {
        res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Avatar must be an https address or a site path.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      updates.avatarUrl = avatar === '' ? null : avatar;
    }
    if (parsed.data.newPassword !== undefined) {
      // The same per-account budget as every other current-password check:
      // guessing here must not be a way around it from many addresses.
      try {
        if (!parsed.data.currentPassword) throw new AuthError('INVALID_PASSWORD', 'Current password is incorrect.', 403);
        await verifyCurrentPassword(existing, parsed.data.currentPassword);
      } catch (err) {
        if (err instanceof AuthError && err.httpStatus === 429) {
          res.status(429).json({ success: false, error: { code: err.code, message: err.message, httpStatus: 429 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
          return;
        }
        // A server fault (database down) is not a wrong password: let the
        // error handler answer 500 instead of telling the user they mistyped.
        if (!(err instanceof AuthError)) throw err;
        res.status(403).json({
          success: false,
          error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect.', httpStatus: 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      updates.passwordHash = await hashPassword(parsed.data.newPassword);
    }

    await execRun(db.update(users).set(updates).where(eq(users.id, userId)));
    if (!updates.passwordHash && parsed.data.endApplicationPasswords) {
      // Ending them on its own (a lost integration, no password change):
      // the checkbox next to the new password also works by itself.
      const { applicationPasswords } = schemaFor(db);
      await execRun(db.delete(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
      notifyCredentialChange(existing, 'app-passwords-ended');
    }
    if (updates.passwordHash) {
      notifyCredentialChange(existing, 'password');
      // Sign out everywhere else; keep this browser's session and the user's app passwords.
      const { sessions, applicationPasswords } = schemaFor(db);
      const current = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';
      await execRun(
        db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, hashSessionToken(current))))
      );
      if (parsed.data.endApplicationPasswords) {
        await execRun(db.delete(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
      }
    }
    const updated = await execGet(
      db
        .select({
          id: users.id,
          username: users.username,
          email: users.email,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          roleId: users.roleId,
        })
        .from(users)
        .where(eq(users.id, userId))
    );

    if (updated && parsed.data.displayName !== undefined && parsed.data.displayName !== existing.displayName) {
      fireHook('profile_update', { userId, username: updated.username, displayName: updated.displayName, roleId: updated.roleId, status: existing.status });
    }
    res.status(200).json({
      success: true,
      data: { user: updated },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
