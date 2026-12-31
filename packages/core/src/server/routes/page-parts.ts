/**
 * @module routes/page-parts.ts
 * @description Mayo's stylesheet and script for plugin pages (services/plugins/plugin-views.ts), and the
 * visitor's own cart for the side drawer: the `cart` view of the plugin page at /cart. Never cached or shared.
 */

import type { NextFunction, Request, Response } from 'express';
import { fileURLToPath } from 'node:url';
import { resolvePluginPage } from '../services/plugins/plugin-pages.js';
import { renderCartDrawer } from '../services/plugins/plugin-views.js';
import { pluginPageUser } from '../services/themes/route-resolver.js';
import { unexpectedInput } from '../http/unexpected-input.js';

const PARTS_DIR = fileURLToPath(new URL('../parts/', import.meta.url));

/** GET /__mayo/parts.css and /__mayo/parts.js */
export function servePagePart(req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(req.path.endsWith('.css') ? 'parts.css' : 'parts.js', { root: PARTS_DIR, cacheControl: false });
}

/** GET /__mayo/cart -> { count, html }; 404 when no active plugin gives a cart view. */
export async function serveCart(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Vary', 'Cookie');
    const issues = unexpectedInput(req);
    if (issues.length) {
      res.status(400).json({ error: issues[0]!.message, details: issues });
      return;
    }
    const cookie = req.headers.cookie;
    const page = await resolvePluginPage(new URL('/cart', 'http://localhost'), await pluginPageUser({ cookie }), cookie, true);
    const attrs = page?.kind === 'page' ? (page.post.contentBlocks[0] as { attrs?: { plugin?: unknown; view?: unknown } } | undefined)?.attrs : undefined;
    const drawer = attrs?.view ? renderCartDrawer(attrs.plugin, attrs.view) : null;
    if (drawer) res.json(drawer);
    else res.status(404).json({ error: 'No cart' });
  } catch (err) {
    next(err);
  }
}
