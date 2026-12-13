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
const g = globalThis as unknown as Record<string, Set<string> | undefined>;
const allowed: Set<string> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Set<string>());

export const allowVisitor = (plugin: string): void => void allowed.add(plugin);
export const releaseVisitor = (plugin: string): void => void allowed.delete(plugin);
export const usesVisitor = (plugin: string): boolean => allowed.has(plugin);
export const newVisitorValue = (): string => randomBytes(16).toString('hex');

export function visitorCookie(cookieHeader: string | undefined): string | null {
  const match = new RegExp(`(?:^|;\\s*)${VISITOR_COOKIE}=([a-f0-9]{32})(?:;|$)`).exec(cookieHeader ?? '');
  return match ? match[1]! : null;
}

/** This plugin's id for the visitor, or null without the permission or the cookie. */
export function visitorIdFor(plugin: string, cookieHeader: string | undefined): string | null {
  const value = allowed.has(plugin) ? visitorCookie(cookieHeader) : null;
  return value ? createHash('sha256').update(`${plugin}:${value}`).digest('hex').slice(0, 32) : null;
}
