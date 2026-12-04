/**
 * @module services/plugins/core-hooks.ts
 * @description Fires core action hooks (WordPress names where the meaning is the same) after a change
 * has succeeded. Fire-and-forget: a slow or failing plugin never delays or breaks the request.
 * Payloads are plain JSON with ids and names only: never passwords, tokens, emails of other users
 * or secret settings. Plugins listen with `ctx.hooks.on(name, fn)` and the `hooks:<name>` permission.
 */

import { pluginEngine } from './plugin-engine.js';

export function fireHook(name: string, payload: Record<string, unknown>): void {
  void pluginEngine.hooks.emit(name, payload).catch(() => undefined);
}
