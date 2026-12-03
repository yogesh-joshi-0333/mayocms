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

export function registerRouteAction(plugin: string, name: string, run: RouteActionRunner): void {
  actions.set(`${plugin}/${name}`, { plugin, name, run });
}

export function removeRouteActionsForPlugin(plugin: string): void {
  for (const [id, a] of actions) if (a.plugin === plugin) actions.delete(id);
}

/** Actions of plugins that are running with an approved `routes:action` permission. */
export function listRouteActions(): Array<{ id: string; plugin: string; name: string }> {
  return [...actions.entries()].map(([id, a]) => ({ id, plugin: a.plugin, name: a.name })).sort((x, y) => x.id.localeCompare(y.id));
}

export function getRouteAction(id: string): RouteActionRunner | null {
  return actions.get(id)?.run ?? null;
}
