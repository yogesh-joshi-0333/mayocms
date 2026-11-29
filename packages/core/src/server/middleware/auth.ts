/**
 * @module middleware/auth.ts
 * @description Express authentication and RBAC authorization guards.
 *
 * Related: TASK-202, FR-AUTH-001, FR-AUTH-002, modules/auth-and-rbac.md
 */

import { join } from 'node:path';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getDatabase } from '../db/client.js';
import {
  getSessionCookieName,
  resolveSession,
  type UserSession,
} from '../services/auth/auth-service.js';
import { verifyBasicAuthAppPassword } from '../services/auth/app-passwords.js';
import { getSiteDir } from '../config/paths.js';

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

function extractSessionCookie(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.[getSessionCookieName()];
}

/**
 * Attaches req.userSession if a valid session cookie or Basic Auth Application Password is present, without rejecting anonymous requests.
 */
export function optionalAuth(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    void (async () => {
      const token = extractSessionCookie(req);
      if (token) {
        const { db } = getDatabase(getDbPath());
        const session = await resolveSession(db, token);
        if (session) {
          req.userSession = session;
          next();
          return;
        }
      }

      if (req.headers.authorization?.startsWith('Basic ')) {
        const { db } = getDatabase(getDbPath());
        const basicUser = await verifyBasicAuthAppPassword(db, req.headers.authorization);
        if (basicUser) {
          req.userSession = {
            sessionId: 'app-password',
            user: basicUser,
            expiresAt: new Date(Date.now() + 3600_000),
          };
        }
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
      if (authHeader?.startsWith('Basic ')) {
        const { db } = getDatabase(getDbPath());
        const basicUser = await verifyBasicAuthAppPassword(db, authHeader);
        if (basicUser) {
          req.userSession = {
            sessionId: 'app-password',
            user: basicUser,
            expiresAt: new Date(Date.now() + 3600_000),
          };
          next();
          return;
        }
        res.status(401).json({
          success: false,
          error: {
            code: 'AUTH_UNAUTHORIZED',
            message: 'Invalid application password credentials.',
            httpStatus: 401,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      const { db } = getDatabase(getDbPath());
      const session = await resolveSession(db, token);
      if (!session) {
        res.clearCookie(getSessionCookieName(), { path: '/' });
        res.status(401).json({
          success: false,
          error: {
            code: 'AUTH_SESSION_EXPIRED',
            message: 'Your session has expired or is invalid. Please sign in again.',
            httpStatus: 401,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      req.userSession = session;
      next();
    })().catch(next);
  };
}

/**
 * Requires an authenticated session AND the specified RBAC permission.
 * Responds 403 AUTH_FORBIDDEN if the user's role lacks the permission.
 */
export function requirePermission(permission: string): RequestHandler {
  const authGuard = requireAuth();

  return (req: Request, res: Response, next: NextFunction): void => {
    authGuard(req, res, () => {
      const session = req.userSession;
      if (!session) return;

      const hasPermission =
        session.user.roleId === 'super-admin' || session.user.permissions.includes(permission);

      if (!hasPermission) {
        res.status(403).json({
          success: false,
          error: {
            code: 'AUTH_FORBIDDEN',
            message: `Insufficient permissions. Required: ${permission}`,
            httpStatus: 403,
          },
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }

      next();
    });
  };
}
