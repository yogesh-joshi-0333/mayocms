/**
 * @module install-guard.ts
 * @description Express middleware that redirects ALL requests to /setup
 * if the application has not been installed (i.e., installed.lock is absent).
 *
 * Related: FR-INST-001
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { getSiteDir } from '../config/paths.js';

// Routes that bypass the installation guard
const ALLOWED_PATHS = ['/setup', '/api/v1/setup'];

function getLockFilePath(): string {
  const baseDir = getSiteDir();
  return join(baseDir, 'data', 'installed.lock');
}

export function installGuard(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Allow setup-related routes even when not installed
    const isAllowed = ALLOWED_PATHS.some((prefix) => req.path.startsWith(prefix));
    if (isAllowed) {
      next();
      return;
    }

    // Allow static assets to pass through
    if (
      req.path.startsWith('/uploads') ||
      req.path.startsWith('/_astro') ||
      req.path.startsWith('/admin-assets')
    ) {
      next();
      return;
    }

    // Check installation status
    if (!existsSync(getLockFilePath())) {
      // Not installed — redirect to setup wizard
      if (req.path.startsWith('/api/')) {
        // API calls get JSON error response, not redirect
        res.status(503).json({
          success: false,
          error: {
            code: 'SYSTEM_NOT_INSTALLED',
            message: 'astro-press has not been installed yet. Please complete the setup wizard.',
            httpStatus: 503,
          },
          meta: { timestamp: new Date().toISOString(), version: '0.1.0' },
        });
        return;
      }

      // Browser requests get redirected
      res.redirect(302, '/setup');
      return;
    }

    // Installed — continue to next middleware
    next();
  };
}
