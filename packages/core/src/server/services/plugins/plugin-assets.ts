/**
 * @module services/plugins/plugin-assets.ts
 * @description Static plugin assets (Plugin Platform v2, P1-10): files in a plugin's `assets/`
 * folder are served at `/plugin-assets/<slug>/<file>` while the plugin is active, and the
 * stylesheets listed in plugin.json `assets.styles` are linked on every public page.
 *
 * Only CSS, images and fonts. JavaScript is never served: same-origin scripts would run with the
 * powers of any signed-in admin visiting the site, which the plugin sandbox exists to prevent.
 * Responses carry `nosniff` and a CSP with `sandbox`, so a file opened directly (an SVG, say)
 * cannot run script either. The site CSP stays unchanged.
 */

import { existsSync, realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import type { Request, Response } from 'express';
import { z } from 'zod';

export const ASSET_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const MAX_ASSET_BYTES = 5 * 1024 * 1024;

const StylePath = z
  .string()
  .regex(/^assets\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)*\.css$/, 'Styles must be .css files inside assets/.')
  .refine((p) => p.length <= 127, 'Style paths are at most 127 characters.');
export const PluginAssetsSchema = z.object({
  /** Stylesheets linked on every public page, e.g. ["assets/shop.css"]. */
  styles: z
    .array(StylePath)
    .max(5)
    .optional()
    .default([])
    .refine((styles) => new Set(styles).size === styles.length, 'Styles must be unique.'),
});
export type PluginAssets = z.infer<typeof PluginAssetsSchema>;

interface Registered {
  root: string;
  styles: string[];
}

const GLOBAL_KEY = '__mayo_plugin_assets__';
const g = globalThis as unknown as Record<string, Map<string, Registered> | undefined>;
const registry: Map<string, Registered> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, Registered>());

/** Called when a plugin starts: its assets/ folder becomes servable. */
export function registerPluginAssets(slug: string, pluginDir: string, assets: PluginAssets | undefined): void {
  const root = resolve(pluginDir, 'assets');
  if (!existsSync(root)) {
    registry.delete(slug);
    return;
  }
  let realRoot: string;
  try {
    // An assets/ symlink pointing outside the plugin folder must not make
    // arbitrary .css/.svg files on the host servable under this plugin.
    realRoot = realpathSync(root);
    if (!realRoot.startsWith(realpathSync(pluginDir) + sep)) {
      registry.delete(slug);
      return;
    }
  } catch {
    registry.delete(slug);
    return;
  }
  // Link only styles that will actually be served: real files inside assets/,
  // within the size cap, each once. A symlinked or oversized style used to be
  // linked on every page and then answer 404.
  const styles = [...new Set(assets?.styles ?? [])].filter((p) => {
    try {
      const real = realpathSync(resolve(pluginDir, p));
      const stat = statSync(real);
      return real.startsWith(realRoot + sep) && stat.isFile() && stat.size <= MAX_ASSET_BYTES;
    } catch {
      return false;
    }
  });
  registry.set(slug, { root, styles });
}

export function releasePluginAssets(slug: string): void {
  registry.delete(slug);
}

/** `<link>` tags for the stylesheets of active plugins (added to the public `head`). */
export function pluginStyleLinks(): string {
  const out: string[] = [];
  for (const [slug, r] of registry) {
    for (const p of r.styles) out.push(`<link rel="stylesheet" href="/plugin-assets/${slug}/${p.slice('assets/'.length)}">`);
  }
  return out.join('\n');
}

/** GET /plugin-assets/:slug/<file> */
export function servePluginAsset(req: Request, res: Response): void {
  const m = /^\/plugin-assets\/([a-z0-9-]+)\/(.+)$/.exec(req.path);
  const entry = m ? registry.get(m[1]!) : undefined;
  const type = m ? ASSET_TYPES[extname(m[2]!).toLowerCase()] : undefined;
  if (!m || !entry || !type) {
    res.status(404).end();
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(m[2]!);
  } catch {
    res.status(404).end();
    return;
  }
  // NUL/control characters and Windows separators never name a servable asset;
  // resolve()/statSync() throw on some of them, which used to answer 500.
  if (/[\u0000-\u001f\u007f\\]/.test(rel)) {
    res.status(404).end();
    return;
  }
  let real: string;
  let stat: ReturnType<typeof statSync>;
  try {
    const file = resolve(entry.root, ...rel.split('/'));
    if (!file.startsWith(entry.root + sep) || !existsSync(file)) {
      res.status(404).end();
      return;
    }
    // Symlinks must not lead outside the plugin's assets folder.
    real = realpathSync(file);
    const realRoot = realpathSync(entry.root);
    stat = statSync(real);
    if (!real.startsWith(realRoot + sep) || !stat.isFile() || stat.size > MAX_ASSET_BYTES) {
      res.status(404).end();
      return;
    }
  } catch {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; font-src 'self'; style-src 'self'; sandbox");
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(real);
}
