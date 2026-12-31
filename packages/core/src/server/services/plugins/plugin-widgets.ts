/**
 * @module services/plugins/plugin-widgets.ts
 * @description Dashboard widgets (task 155): a plugin declares cards in
 * plugin.json `dashboardWidgets` and Mayo renders them on the admin
 * dashboard from that description — no plugin code runs in the admin. A
 * widget may name a permission; only users holding it (and super-admins)
 * see the card. The card links to the plugin's admin page when it has one.
 */

import type { PluginManifest } from './plugin-loader.js';

export interface DashboardWidget {
  plugin: string;
  pluginName: string;
  id: string;
  title: string;
  description: string | null;
  adminPath: string | null;
}

type WidgetPlugin = { slug: string; name: string; adminPath?: string; dashboardWidgets?: PluginManifest['dashboardWidgets'] };

/** Widgets of the given (active) plugins that this user may see, in plugin then declaration order. */
export function visibleDashboardWidgets(
  plugins: readonly WidgetPlugin[],
  user: { roleId: string; permissions: readonly string[] }
): DashboardWidget[] {
  const out: DashboardWidget[] = [];
  for (const plugin of plugins) {
    for (const widget of plugin.dashboardWidgets ?? []) {
      if (widget.permission && user.roleId !== 'super-admin' && !user.permissions.includes(widget.permission)) continue;
      out.push({
        plugin: plugin.slug,
        pluginName: plugin.name,
        id: widget.id,
        title: widget.title,
        description: widget.description ?? null,
        adminPath: plugin.adminPath ?? null,
      });
    }
  }
  return out;
}
