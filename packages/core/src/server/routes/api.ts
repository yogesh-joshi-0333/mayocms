/**
 * @module api.ts
 * @description Root API router mounting all versioned API sub-routers under /api/v1.
 *
 * Related: Rule 2 (Data Contracts & API Standards)
 */

import { Router, type Request, type Response } from 'express';
import { authRouter } from './auth.js';
import { commentsRouter } from './comments.js';
import { contentDynamicRouter } from './content-dynamic.js';
import { mcpRouter } from './mcp.js';
import { marketplaceRouter } from './marketplace.js';
import { mediaRouter } from './media.js';
import { menusRouter } from './menus.js';
import { dynamicPluginApiDispatcher, pluginsRouter } from './plugins.js';
import { schemaRouter } from './schema.js';
import { searchRouter } from './search.js';
import { settingsRouter } from './settings.js';
import { setupRouter } from './setup.js';
import { taxonomiesRouter } from './taxonomies.js';
import { themesRouter } from './themes.js';
import { toolsRouter } from './tools.js';
import { usersRouter } from './users.js';
import { webhooksRouter } from './webhooks.js';
import { createFormsRouter } from '../../plugins/form-builder/index.js';

export function apiRouter(): Router {
  const router = Router();

  // Health check endpoint
  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      success: true,
      data: {
        status: 'healthy',
        uptime: process.uptime(),
        memoryUsage: process.memoryUsage().rss,
      },
      meta: {
        timestamp: new Date().toISOString(),
        version: '0.1.0',
      },
    });
  });

  // Setup wizard endpoints (Phase 1)
  router.use('/setup', setupRouter());

  // Authentication, Settings & User Management endpoints (Phase 2)
  router.use('/auth', authRouter());
  router.use('/settings', settingsRouter());
  router.use('/users', usersRouter());

  // Dynamic Schema & Content endpoints (Phase 3)
  router.use('/schema', schemaRouter());
  router.use('/content', contentDynamicRouter());
  router.use('/taxonomies', taxonomiesRouter());
  router.use('/comments', commentsRouter());
  router.use('/menus', menusRouter());
  router.use('/tools', toolsRouter());
  router.use('/webhooks', webhooksRouter());
  router.use('/search', searchRouter());
  router.use('/mcp', mcpRouter());

  // Media Library endpoints (Phase 4)
  router.use('/media', mediaRouter());

  // Themes, Plugins & Form Builder endpoints (Phase 6 & 7)
  router.use('/themes', themesRouter());
  router.use('/plugins', pluginsRouter());
  router.use('/marketplace', marketplaceRouter());
  router.use('/forms', createFormsRouter());
  router.use(dynamicPluginApiDispatcher());

  return router;
}
