/**
 * @module services/plugins/plugin-dependencies.ts
 * @description plugin.json `requires: [{ slug, version? }]`: a gateway plugin needs the shop, an add-on its
 * base plugin. A plugin is only switched on when every plugin it requires is installed, active and in the
 * version range; a base plugin cannot be switched off or deleted while an active plugin requires it.
 */

import { satisfiesMayo } from '../shared/mayo-range.js';
import type { DiscoveredPlugin, PluginManifest } from './plugin-loader.js';

type Requirement = NonNullable<PluginManifest['requires']>[number];
type Plugin = Pick<DiscoveredPlugin, 'manifest' | 'isActive'>;

function problem(req: Requirement, plugins: readonly Plugin[]): string | null {
  const found = plugins.find((p) => p.manifest.slug === req.slug);
  const wanted = req.version ? ` ${req.version}` : '';
  if (!found) return `the plugin "${req.slug}"${wanted}, which is not installed`;
  if (req.version && !satisfiesMayo(req.version, found.manifest.version)) {
    return `${found.manifest.name}${wanted}, but version ${found.manifest.version} is installed`;
  }
  if (!found.isActive) return `${found.manifest.name}, which is switched off`;
  return null;
}

/** A sentence for the admin when `plugin` cannot be switched on yet, or null when its requirements are met. */
export function missingRequirements(plugin: Pick<DiscoveredPlugin, 'manifest'>, plugins: readonly Plugin[]): string | null {
  const requires = plugin.manifest.requires ?? [];
  // Requiring itself can never be satisfied (it is off while being switched
  // on); name that plainly instead of "needs itself, which is switched off".
  if (requires.some((r) => r.slug === plugin.manifest.slug)) {
    return `${plugin.manifest.name} requires itself in plugin.json. Remove that requirement, then switch it on.`;
  }
  const unique = [...new Map(requires.map((r) => [`${r.slug}\u0000${r.version ?? ''}`, r])).values()];
  const problems = unique.map((r) => problem(r, plugins)).filter((p): p is string => p !== null);
  return problems.length ? `${plugin.manifest.name} needs ${problems.join('; ')}. Install and switch that on first.` : null;
}

/** Names of the active plugins that require `slug` (it must stay on while they are). */
export function activeDependents(slug: string, plugins: readonly Plugin[]): string[] {
  return plugins
    .filter((p) => p.isActive && p.manifest.slug !== slug && (p.manifest.requires ?? []).some((r) => r.slug === slug))
    .map((p) => p.manifest.name);
}

/** A sentence for the admin when `slug` cannot be switched off or deleted, or null. */
export function dependentsBlocking(slug: string, plugins: readonly Plugin[]): string | null {
  const names = activeDependents(slug, plugins);
  if (!names.length) return null;
  const one = names.length === 1;
  return `${names.join(', ')} ${one ? 'needs' : 'need'} this plugin. Switch ${one ? 'it' : 'them'} off first.`;
}

/**
 * The plugins ordered so each comes after the plugins it requires (start-up order). In a requirement
 * loop the first one seen starts first; its own check then reports what is missing.
 */
export function requirementOrder<T extends Pick<DiscoveredPlugin, 'manifest'>>(plugins: readonly T[]): T[] {
  const bySlug = new Map(plugins.map((p) => [p.manifest.slug, p]));
  const seen = new Set<string>();
  const out: T[] = [];
  const visit = (p: T): void => {
    if (seen.has(p.manifest.slug)) return;
    seen.add(p.manifest.slug);
    for (const req of p.manifest.requires ?? []) {
      const dep = bySlug.get(req.slug);
      if (dep) visit(dep);
    }
    out.push(p);
  };
  plugins.forEach(visit);
  return out;
}
