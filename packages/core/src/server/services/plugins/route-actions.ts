/**
 * @module services/plugins/route-actions.ts
 * @description Named actions sandboxed plugins register with `ctx.routes.action(name, handler)`
 * (permission `routes:action`). Admin → Routes can point a no-code route at one ("<plugin>/<name>").
 * The handler runs in the plugin's process with the usual RPC timeout and failure counter.
 */

/** What a plugin action receives: never cookies, tokens or headers. */
export interface RouteActionRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  viewer: { isMember: boolean; roleId: string | null };
}

export type RouteActionRunner = (request: RouteActionRequest) => Promise<unknown>;

export const ROUTE_ACTION_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const actions = new Map<string, { plugin: string; name: string; run: RouteActionRunner }>();

const PLUGIN_SLUG = /^[a-z0-9-]{1,128}$/;
export const MAX_ROUTE_ACTIONS_PER_PLUGIN = 100;

/** Registers an action; false (and nothing changes) for a bad name, a duplicate, or too many. The first registration wins. */
export function registerRouteAction(plugin: string, name: string, run: RouteActionRunner): boolean {
  if (typeof plugin !== 'string' || !PLUGIN_SLUG.test(plugin) || typeof name !== 'string' || !ROUTE_ACTION_NAME.test(name) || typeof run !== 'function') return false;
  const id = `${plugin}/${name}`;
  if (actions.has(id)) return false;
  let owned = 0;
  for (const a of actions.values()) if (a.plugin === plugin) owned++;
  if (owned >= MAX_ROUTE_ACTIONS_PER_PLUGIN) return false;
  actions.set(id, { plugin, name, run });
  return true;
}

export function removeRouteActionsForPlugin(plugin: string): void {
  for (const [id, a] of actions) if (a.plugin === plugin) actions.delete(id);
}

/** Actions of plugins that are running with an approved `routes:action` permission. */
export function listRouteActions(): Array<{ id: string; plugin: string; name: string }> {
  return [...actions.entries()].map(([id, a]) => ({ id, plugin: a.plugin, name: a.name })).sort((x, y) => x.id.localeCompare(y.id));
}

export function getRouteAction(id: string): RouteActionRunner | null {
  if (typeof id !== 'string') return null;
  const slash = id.indexOf('/');
  if (slash < 1 || slash !== id.lastIndexOf('/')) return null;
  if (!PLUGIN_SLUG.test(id.slice(0, slash)) || !ROUTE_ACTION_NAME.test(id.slice(slash + 1))) return null;
  return actions.get(id)?.run ?? null;
}
