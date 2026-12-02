/**
 * @module index.ts
 * @description Public entry of the `mayocms` package for site code: `mayo.config.ts`,
 * `routes.ts`, `controllers/` and `middleware/` (see docs/developer-guide.md).
 */

export { defineConfig, type MayoConfig } from './config/site-config.js';
export type { ControllerContext, ControllerHandler, RouteDefinition, SiteMiddleware } from './site-app.js';
