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
import { claimDownloadUse, hasDownloadUse, resolvePluginFile, verifyDownloadToken } from '../services/plugins/plugin-files.js';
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
      // The address itself is the credential: no answer (file, refusal or range) may be
      // shared-cached, sniffed into another type, or leaked through a Referer.
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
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
      let size: number;
      try {
        size = statSync(path).size;
      } catch {
        return notFound();
      }
      const setFileHeaders = () => {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(size));
        res.setHeader('Content-Disposition', `attachment; filename="${grant.filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
      };
      // A limited link spends one use only on a full GET that serves the file (#100).
      // HEAD (a size probe) and Range (a resume attempt) spend nothing: HEAD gets the
      // headers only, and Range is refused without any of the file, so neither can be
      // used to fetch the file past the limit. A spent link 404s for all three.
      // An unlimited link keeps the old behaviour: a Range header is ignored and the
      // whole file is served with a 200, so resume / download managers still work.
      if (req.method === 'HEAD') {
        if (!(await hasDownloadUse(getDb(), grant))) return notFound();
        res.status(200);
        setFileHeaders();
        return void res.end();
      }
      if (grant.maxUses !== null && req.headers.range) {
        if (!(await hasDownloadUse(getDb(), grant))) return notFound();
        res.setHeader('Content-Range', `bytes */${size}`);
        res.setHeader('Accept-Ranges', 'none');
        return void res.status(416).json({
          success: false,
          error: { code: 'DOWNLOAD_RANGE_NOT_SUPPORTED', message: 'Download the whole file with a plain GET request.', httpStatus: 416 },
          meta: meta(),
        });
      }
      if (!(await claimDownloadUse(getDb(), grant))) return notFound();
      res.status(200);
      setFileHeaders();
      createReadStream(path).on('error', () => res.destroy()).pipe(res);
    }
  );

  return router;
}
