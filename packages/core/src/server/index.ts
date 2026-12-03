/**
 * @module index.ts
 * @description Public entry of the `mayocms` package for site code: `mayo.config.ts`,
 * `routes.ts`, `controllers/`, `middleware/` and `models/` (see docs/developer-guide.md).
 */

export { defineConfig, type MayoConfig } from './config/site-config.js';
export type { ControllerContext, ControllerHandler, RouteDefinition, SiteMiddleware } from './site-app.js';
export { defineModel, type ModelDefinition, type ModelField, type ModelFieldType, type ModelInput } from './services/schema/model-ddl.js';
