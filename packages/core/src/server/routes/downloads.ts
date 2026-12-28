/**
 * @module routes/downloads.ts
 * @description `GET /api/v1/downloads/:token`: serves a plugin's private file for a signed,
 * short-lived link (services/plugins/plugin-files.ts). No session needed: the plugin checked the
 * visitor before it signed the link. Refused when the plugin is no longer running with `files:private`.
 */

import { createReadStream, statSync } from 'node:fs';
import { Router, type Request, type Response } from 'express';
import { getDatabase, type MayoDB } from '../db/client.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { claimDownloadUse, resolvePluginFile, verifyDownloadToken } from '../services/plugins/plugin-files.js';
import { getRunningPluginPermissions } from '../services/plugins/plugin-loader.js';
import { API_VERSION } from '../http/api-version.js';

export interface DownloadsRouterDeps {
  getDb?: () => MayoDB;
  siteDir?: string;
  /** True when the plugin may still serve files (default: running with `files:private`). */
  pluginAllowed?: (slug: string) => boolean;
}

const meta = () => ({ timestamp: new Date().toISOString(), version: API_VERSION });

export function downloadsRouter(deps: DownloadsRouterDeps = {}): Router {
  const router = Router();
  const getDb = deps.getDb ?? (() => getDatabase().db);
  const pluginAllowed = deps.pluginAllowed ?? ((slug: string) => getRunningPluginPermissions(slug)?.includes('files:private') ?? false);

  router.get(
    '/:token',
    createRateLimiter({ name: 'plugin-downloads', max: 120, windowMs: 60_000 }),
    async (req: Request, res: Response) => {
      const notFound = () =>
        void res.status(404).json({
          success: false,
          error: { code: 'DOWNLOAD_NOT_FOUND', message: 'This download link is invalid or has expired.', httpStatus: 404 },
          meta: meta(),
        });
      const grant = await verifyDownloadToken(getDb(), String(req.params.token ?? ''));
      if (!grant || !pluginAllowed(grant.plugin)) return notFound();
      const path = resolvePluginFile(grant.plugin, grant.name, deps.siteDir);
      if (!path) return notFound();
      // A limited link spends one use only once the download will really be served (#100).
      if (!(await claimDownloadUse(getDb(), grant))) return notFound();
      res.status(200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(statSync(path).size));
      res.setHeader('Content-Disposition', `attachment; filename="${grant.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      createReadStream(path).on('error', () => res.destroy()).pipe(res);
    }
  );

  return router;
}
