/**
 * @module services/plugins/plugin-visitor.ts
 * @description Lets a plugin with the `site:session` permission recognise a returning visitor, e.g. to
 * keep a shopping cart. The browser holds one random cookie; each plugin is given only its own hash of it,
 * so two plugins cannot link their records, and no plugin ever sees the cookie.
 */

import { createHash, randomBytes } from 'node:crypto';

export const VISITOR_COOKIE = 'mayo_visitor';

// One registry per process: the Astro SSR bundle has its own copy of this module.
const GLOBAL_KEY = '__mayo_plugin_visitors__';
const g = globalThis as unknown as Record<string, unknown>;

/** A plugin slug as the router reads it; anything else can never hold the permission. */
const validPlugin = (plugin: unknown): plugin is string =>
  typeof plugin === 'string' && plugin.length <= 100 && /^[a-z0-9][a-z0-9-]*$/.test(plugin);

/** The shared registry, rebuilt when another bundle left something else under the key. */
function allowed(): Set<string> {
  const current = g[GLOBAL_KEY];
  if (current instanceof Set) {
    for (const entry of current) if (!validPlugin(entry)) current.delete(entry);
    return current as Set<string>;
  }
  const fresh = new Set<string>();
  g[GLOBAL_KEY] = fresh;
  return fresh;
}

export const allowVisitor = (plugin: string): void => {
  if (validPlugin(plugin)) allowed().add(plugin);
};
export const releaseVisitor = (plugin: string): void => {
  if (validPlugin(plugin)) allowed().delete(plugin);
};
export const usesVisitor = (plugin: string): boolean => validPlugin(plugin) && allowed().has(plugin);
export const newVisitorValue = (): string => randomBytes(16).toString('hex');

/**
 * The visitor cookie value, or null. Two cookies with this name (one set for
 * another path or a subdomain) make the value ambiguous, so neither is
 * trusted; an oversized header is not scanned at all.
 */
export function visitorCookie(cookieHeader: string | undefined): string | null {
  if (typeof cookieHeader !== 'string' || cookieHeader.length > 16_384) return null;
  let found: string | null = null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== VISITOR_COOKIE) continue;
    if (found !== null) return null;
    found = part.slice(eq + 1).trim();
  }
  return found !== null && /^[a-f0-9]{32}$/.test(found) ? found : null;
}

/** This plugin's id for the visitor, or null without the permission or the cookie. */
export function visitorIdFor(plugin: string, cookieHeader: string | undefined): string | null {
  const value = usesVisitor(plugin) ? visitorCookie(cookieHeader) : null;
  return value ? createHash('sha256').update(`${plugin}:${value}`).digest('hex').slice(0, 32) : null;
}
