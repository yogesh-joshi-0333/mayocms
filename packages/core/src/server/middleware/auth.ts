/**
 * @module middleware/auth.ts
 * @description Express authentication and RBAC authorization guards.
 *
 * Related: TASK-202, FR-AUTH-001, FR-AUTH-002, modules/auth-and-rbac.md
 */

import { join } from 'node:path';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getDatabase, type MayoDB } from '../db/client.js';
import {
  getSessionCookieName,
  resolveSession,
  type AuthenticatedUser,
  type UserSession,
} from '../services/auth/auth-service.js';
import { isAiAppPasswordName, isBearerApiTokenHeader, verifyBasicAuthAppPassword, verifyBearerApiToken, type CredentialUser } from '../services/auth/app-passwords.js';
import { can } from '../services/auth/policy.js';
import { mustEnrolMfa } from '../services/auth/mfa-policy.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { createRateLimiter } from './rate-limit.js';
import { getSharedState } from '../services/shared/shared-state.js';

/** Per-credential budget: one leaked or looping token cannot spend the whole site's capacity. */
const credentialLimiter = createRateLimiter({
  name: 'api-credential', max: 600, windowMs: 60_000,
  key: (req) => `app:${req.userSession?.appPasswordId ?? 'none'}`,
  skip: (req) => !req.userSession?.appPasswordId,
});
import { secureCookie } from '../config/secure-cookie.js';

declare global {
  namespace Express {
    interface Request {
      userSession?: UserSession;
    }
  }
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

const aiHeader = (req: Request) => /^(1|true|yes)$/i.test(String(req.headers['x-mayo-ai'] ?? '').trim());

function appPasswordSession(req: Request, basicUser: CredentialUser): UserSession {
  const { appPasswordName, appPasswordId, credentialScopes, credentialKind: _kind, ownerRoleId: _ownerRoleId, ...user } = basicUser;
  return {
    sessionId: 'app-password',
    user,
    expiresAt: new Date(Date.now() + 3600_000),
    appPasswordId,
    ...(credentialScopes === null ? {} : { credentialScopes }),
    ...(aiHeader(req) || isAiAppPasswordName(appPasswordName) ? { aiClient: true } : {}),
  };
}

/**
 * AI clients change the site only through the AI tools (MCP or /api/v1/ai/tools), where the AI
 * policy, proposals and the audit log apply. Other write endpoints refuse them.
 */
function refuseAiWrite(req: Request, res: Response): boolean {
  if (!req.userSession?.aiClient || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return false;
  const path = req.originalUrl.split('?')[0] ?? '';
  if (/^\/api\/v1\/mcp\/?$/.test(path) || path.startsWith('/api/v1/ai/tools/')) return false;
  res.status(403).json({
    success: false,
    error: { code: 'AI_WRITE_REFUSED', message: 'AI clients change the site through the AI tools (MCP or POST /api/v1/ai/tools/:name).', httpStatus: 403 },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
  return true;
}

/** mfa_required_roles: until they enrol, a listed role may only use the auth endpoints (enrolment, /me, logout). */
async function mfaEnrolmentPending(req: Request, db: MayoDB, user: AuthenticatedUser): Promise<boolean> {
  return !req.originalUrl.startsWith('/api/v1/auth/') && (await mustEnrolMfa(db, user));
}

export function refuseUntilMfa(res: Response): void {
  res.status(403).json({
    success: false,
    error: {
      code: 'MFA_ENROLMENT_REQUIRED',
      message: 'Your role requires two-factor authentication. Set it up under Account > Security to continue.',
      httpStatus: 403,
    },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}


/**
 * Failed credential guesses per address: the success budget above never
 * counted failures, so application passwords and API tokens could be guessed
 * without limit (each guess a database lookup). Thirty failures in fifteen
 * minutes from one address pauses credential sign-in from that address,
 * like the login budget; a browser session is unaffected.
 */
export const MAX_CREDENTIAL_FAILURES = 30;
const CREDENTIAL_FAILURE_WINDOW_MS = 15 * 60_000;

async function verifyCredentialHeader(
  req: Request,
  db: MayoDB
): Promise<{ user: CredentialUser | null; throttled: boolean }> {
  const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
  const state = getSharedState();
  const failures = (await state.counts('rl:credential-failures', [ip])).get(ip) ?? 0;
  if (failures >= MAX_CREDENTIAL_FAILURES) return { user: null, throttled: true };
  const header = req.headers.authorization;
  const user = header?.startsWith('Basic ')
    ? await verifyBasicAuthAppPassword(db, header, req.ip)
    : await verifyBearerApiToken(db, header, req.ip);
  if (!user) await state.hit('rl:credential-failures', ip, CREDENTIAL_FAILURE_WINDOW_MS);
  return { user, throttled: false };
}

function refuseThrottledCredential(res: Response): void {
  res.setHeader('Retry-After', String(CREDENTIAL_FAILURE_WINDOW_MS / 1000));
  res.status(429).json({
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many failed sign-in attempts from this address. Please try again in 15 minutes.',
      httpStatus: 429,
    },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

function extractSessionCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.[getSessionCookieName()];
}

/**
 * Attaches req.userSession if a valid session cookie or Basic Auth Application Password is present, without rejecting anonymous requests.
 */
export function optionalAuth(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const token = extractSessionCookie(req);
      if (token) {
        const { db } = getDatabase(getDbPath());
        const session = await resolveSession(db, token);
        // Somebody who must still set up two-factor is a visitor here, as they are for the routes that require a sign-in.
        if (session && (await mfaEnrolmentPending(req, db, session.user))) {
          next();
          return;
        }
        if (session) {
          req.userSession = aiHeader(req) ? { ...session, aiClient: true } : session;
          // Routes behind optionalAuth check permissions themselves; the AI policy applies to them too.
          if (refuseAiWrite(req, res)) return;
          next();
          return;
        }
      }

      if (req.headers.authorization?.startsWith('Basic ') || isBearerApiTokenHeader(req.headers.authorization)) {
        const { db } = getDatabase(getDbPath());
        // Throttled: the credential is not even checked; the visitor stays
        // anonymous here instead of the whole public page answering 429.
        const { user: basicUser } = await verifyCredentialHeader(req, db);
        if (basicUser && !(await mfaEnrolmentPending(req, db, basicUser))) req.userSession = appPasswordSession(req, basicUser);
        if (refuseAiWrite(req, res)) return;
        if (basicUser) { await credentialLimiter(req, res, next); return; }
      }
      next();
    })().catch(next);
  };
}

/**
 * Requires a valid authenticated session cookie or Basic Auth Application Password. Responds 401 AUTH_UNAUTHORIZED if absent/invalid.
 */
export function requireAuth(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Basic ') || isBearerApiTokenHeader(authHeader)) {
        const { db } = getDatabase(getDbPath());
        const { user: basicUser, throttled } = await verifyCredentialHeader(req, db);
        if (throttled) {
          refuseThrottledCredential(res);
          return;
        }
        if (basicUser) {
          if (await mfaEnrolmentPending(req, db, basicUser)) {
            refuseUntilMfa(res);
            return;
          }
          req.userSession = appPasswordSession(req, basicUser);
          if (refuseAiWrite(req, res)) return;
          await credentialLimiter(req, res, next);
          return;
        }
        res.status(401).json({
          success: false,
          error: {
            code: 'AUTH_UNAUTHORIZED',
            message: 'Invalid application password or API token credentials.',
            httpStatus: 401,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const token = extractSessionCookie(req);
      if (!token) {
        res.status(401).json({
          success: false,
          error: {
            code: 'AUTH_UNAUTHORIZED',
            message: 'Authentication required. Please sign in.',
            httpStatus: 401,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const { db } = getDatabase(getDbPath());
      const session = await resolveSession(db, token);
      if (!session) {
        res.clearCookie(getSessionCookieName(), { path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookie(req) });
        res.status(401).json({
          success: false,
          error: {
            code: 'AUTH_SESSION_EXPIRED',
            message: 'Your session has expired or is invalid. Please sign in again.',
            httpStatus: 401,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      if (await mfaEnrolmentPending(req, db, session.user)) {
        refuseUntilMfa(res);
        return;
      }

      req.userSession = aiHeader(req) ? { ...session, aiClient: true } : session;
      if (refuseAiWrite(req, res)) return;
      next();
    })().catch(next);
  };
}

/**
 * Requires an authenticated session AND the specified RBAC permission (checked by `can()`).
 * Responds 403 AUTH_FORBIDDEN if the user's role lacks the permission.
 */
export function requirePermission(permission: string): RequestHandler {
  const authGuard = requireAuth();

  return (req: Request, res: Response, next: NextFunction): void => {
    authGuard(req, res, (err?: unknown) => {
      if (err) return next(err);
      const session = req.userSession;
      if (!session) return;

      if (!can(session.user, permission)) {
        const scoped = session.credentialScopes !== undefined;
        res.status(403).json({
          success: false,
          error: {
            code: scoped ? 'TOKEN_SCOPE' : 'AUTH_FORBIDDEN',
            message: scoped
              ? `This API credential does not have the ${permission} scope.`
              : `Insufficient permissions. Required: ${permission}`,
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      next();
    });
  };
}

/** Like requirePermission, but holding any one of the named permissions passes (aliases). */
export function requireAnyPermission(permissions: readonly string[]): RequestHandler {
  const authGuard = requireAuth();
  return (req: Request, res: Response, next: NextFunction): void => {
    authGuard(req, res, (err?: unknown) => {
      if (err) return next(err);
      const session = req.userSession;
      if (!session) return;
      if (!permissions.some((permission) => can(session.user, permission))) {
        const scoped = session.credentialScopes !== undefined;
        res.status(403).json({
          success: false,
          error: {
            code: scoped ? 'TOKEN_SCOPE' : 'AUTH_FORBIDDEN',
            message: scoped
              ? `This API credential does not have any of these scopes: ${permissions.join(', ')}.`
              : `Insufficient permissions. Required: ${permissions.join(' or ')}`,
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      next();
    });
  };
}

/** A super-admin, or anyone holding the named permission, passes. */
export function requireSuperAdminOrPermission(permission: string, message: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.userSession?.user;
    if (user && (user.roleId === 'super-admin' || user.permissions.includes(permission))) {
      next();
      return;
    }
    res.status(403).json({
      success: false,
      error: { code: 'AUTH_FORBIDDEN', message, httpStatus: 403 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  };
}

/** Only a super-admin passes (for actions that hold every account's secrets, or run code). */
export function requireSuperAdmin(message: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.userSession?.user.roleId === 'super-admin') {
      next();
      return;
    }
    res.status(403).json({
      success: false,
      error: { code: 'AUTH_FORBIDDEN', message, httpStatus: 403 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  };
}
