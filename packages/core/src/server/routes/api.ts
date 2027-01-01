/**
 * @module api.ts
 * @description Root API router mounting all versioned API sub-routers under /api/v1.
 *
 * Related: Rule 2 (Data Contracts & API Standards)
 */

import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db/client.js';
import { getHealthReport } from '../services/system/system-info.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { authRouter } from './auth.js';
import { commentsRouter } from './comments.js';
import { contentDynamicRouter } from './content-dynamic.js';
import { customizerRouter } from './customizer.js';
import { mcpRouter } from './mcp.js';
import { aiRouter, refreshAgentsAfterChange } from './ai.js';
import { marketplaceRouter } from './marketplace.js';
import { mediaRouter } from './media.js';
import { menusRouter } from './menus.js';
import { widgetsRouter } from './widgets.js';
import { modelsRouter } from './models.js';
import { noCodeRoutesRouter } from './no-code-routes.js';
import { redirectsRouter } from './redirects.js';
import { dynamicPluginApiDispatcher, pluginsRouter } from './plugins.js';
import { schemaRouter } from './schema.js';
import { optionalAuth } from '../middleware/auth.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { searchRouter } from './search.js';
import { settingsRouter } from './settings.js';
import { setupRouter } from './setup.js';
import { taxonomiesRouter } from './taxonomies.js';
import { themesRouter } from './themes.js';
import { designRouter } from './design.js';
import { toolsRouter } from './tools.js';
import { importGenericRouter } from './import-generic.js';
import { embedRouter } from './embed.js';
import { editorPatternsRouter } from './editor-patterns.js';
import { contentViewsRouter } from './content-views.js';
import { usersRouter } from './users.js';
import { notificationsRouter } from './notifications.js';
import { auditRouter } from './audit.js';
import { webhooksRouter } from './webhooks.js';
import { paymentsRouter } from './payments.js';
import { downloadsRouter } from './downloads.js';
import { createFormsRouter } from '../../plugins/form-builder/index.js';
import { API_VERSION } from '../http/api-version.js';

export function apiRouter(): Router {
  const router = Router();

  // Health check for load balancers and the updater: 200 or 503. Versions, uptime and job counts help an attacker pick
  // a target, so only people who manage the site get the full report.
  router.get('/health', async (req: Request, res: Response) => {
    const { db } = getDatabase();
    const report = await getHealthReport(db);
    const healthy = report.status === 'healthy';
    if (healthy) await new Promise<void>((done, fail) => optionalAuth()(req, res, (err?: unknown) => (err ? fail(err as Error) : done())));
    const user = req.userSession?.user;
    const mayManage = !!user && (user.roleId === 'super-admin' || user.permissions.includes('settings:manage'));
    res.status(healthy ? 200 : 503).json({
      success: healthy,
      data: mayManage ? report : { status: report.status },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // Idempotency-Key stored answers for signed-in writes (task 141); no-op without the header.
  router.use(idempotencyMiddleware());

  // Setup wizard endpoints (Phase 1)
  router.use('/setup', setupRouter());

  // Authentication, Settings & User Management endpoints (Phase 2)
  router.use('/auth', authRouter());
  router.use('/settings', settingsRouter());
  router.use('/users', usersRouter());
  router.use('/notifications', notificationsRouter());
  router.use('/audit', auditRouter());

  // Dynamic Schema & Content endpoints (Phase 3)
  // Keeps a generated site AGENTS.md in step with models, post types, routes, plugins and themes.
  router.use(['/schema', '/routes', '/plugins', '/themes'], refreshAgentsAfterChange());
  // Models, records, media and the schema change what public pages show: renew the kept pages after a successful write.
  router.use(['/schema', '/models', '/media'], (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.on('finish', () => {
        if (res.statusCode < 400) publicRouteCache.invalidateAll();
      });
    }
    next();
  });
  router.use('/schema', schemaRouter());
  router.use('/content', contentDynamicRouter());
  router.use('/models', modelsRouter());
  router.use('/taxonomies', taxonomiesRouter());
  router.use('/comments', commentsRouter());
  router.use('/menus', menusRouter());
  router.use('/widgets', widgetsRouter());
  router.use('/customizer', customizerRouter());
  router.use('/redirects', redirectsRouter());
  router.use('/routes', noCodeRoutesRouter());
  router.use('/tools', importGenericRouter());
  router.use('/embed', embedRouter());
  router.use('/editor-patterns', editorPatternsRouter());
  router.use('/content-views', contentViewsRouter());
  router.use('/tools', toolsRouter());
  router.use('/webhooks', webhooksRouter());
  router.use('/payments', paymentsRouter());
  router.use('/downloads', downloadsRouter());
  router.use('/search', searchRouter());
  router.use('/mcp', mcpRouter());
  router.use('/ai', aiRouter());

  // Media Library endpoints (Phase 4)
  router.use('/media', mediaRouter());

  // Themes, Plugins & Form Builder endpoints (Phase 6 & 7)
  router.use('/themes', themesRouter());
  router.use('/design', designRouter());
  router.use('/plugins', pluginsRouter());
  router.use('/marketplace', marketplaceRouter());
  router.use('/forms', createFormsRouter());
  router.use(dynamicPluginApiDispatcher());

  return router;
}
