/**
 * @module maintenance.ts
 * @description Turns visitors away with a 503 (and Retry-After) while maintenance mode is on. Admins keep working:
 * the admin screens, sign-in and the tools API are never blocked, and neither is anyone signed in who may change settings.
 *
 * Related: SERVER-TASKS #7, #104
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getSiteDir } from '../config/paths.js';
import { getDatabase } from '../db/client.js';
import { getSessionCookieName, resolveSession } from '../services/auth/auth-service.js';
import { can } from '../services/auth/policy.js';
import { mustEnrolMfa } from '../services/auth/mfa-policy.js';
import { getMaintenanceState, type MaintenanceState, isMaintenanceBypassIp } from '../services/system/maintenance.js';
import { API_VERSION } from '../http/api-version.js';

const ALWAYS_OPEN = [/^\/healthz/, /^\/readyz/, /^\/setup/, /^\/admin(?:\/|$)/, /^\/admin-assets/, /^\/uploads/, /^\/_astro/, /^\/api\/v1\/(?:setup|auth|tools)(?:\/|$)/];

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

async function isAdmin(req: Request): Promise<boolean> {
  const token = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()];
  if (!token) return false;
  try {
    const db = getDatabase().db;
    const session = await resolveSession(db, token);
    return !!session && can(session.user, 'settings:manage') && !(await mustEnrolMfa(db, session.user));
  } catch {
    return false;
  }
}

let cached: { at: number; dir: string; state: MaintenanceState } | null = null;
/** Two small file reads per request are cheap, but one per second is cheaper; a switch takes effect within a second. */
function currentState(): MaintenanceState {
  const dir = getSiteDir();
  const now = Date.now();
  if (!cached || cached.dir !== dir || now - cached.at > 1000) cached = { at: now, dir, state: getMaintenanceState(dir) };
  return cached.state;
}
export function resetMaintenanceCache(): void {
  cached = null;
}

export function maintenanceMode(): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const state = currentState();
    // The sign-in screen needs the site's public name and logo.
    const publicBranding = req.method === 'GET' && req.path === '/api/v1/settings';
    if (!state.active || publicBranding || ALWAYS_OPEN.some((re) => re.test(req.path)) || isMaintenanceBypassIp(req.ip, state.allowedIps) || (await isAdmin(req))) {
      next();
      return;
    }
    const message = state.updating && !state.manual ? 'Mayo is being updated and will be back in a few minutes.' : state.message;
    // Inside a planned window, tell crawlers when it ends (bounded, so a
    // week-long window does not ask them to stay away for a week).
    const windowRetry = state.scheduled?.activeNow
      ? Math.min(86_400, Math.max(30, Math.ceil((Date.parse(state.scheduled.endsAt) - Date.now()) / 1000)))
      : state.retryAfterSeconds;
    res.set({ 'Retry-After': String(windowRetry), 'Cache-Control': 'no-store' });
    if (req.path.startsWith('/api/') || req.accepts(['html', 'json']) === 'json') {
      res.status(503).json({
        success: false,
        error: { code: 'MAINTENANCE_MODE', message, httpStatus: 503 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    res.status(503).type('html').send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Back soon</title></head>` +
        `<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center"><main><h1>Back soon</h1><p>${escapeHtml(message)}</p></main></body></html>`,
    );
  };
}
