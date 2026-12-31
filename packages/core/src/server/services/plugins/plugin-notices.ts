/**
 * @module services/plugins/plugin-notices.ts
 * @description Admin notices from plugins (P1-9), like WordPress `admin_notices`:
 * `ctx.admin.notice('setup', { text, tone, capability })` (permission `admin:notices`).
 * Plain text only (no links or HTML in the admin), at most 5 per plugin, kept while the plugin
 * runs and cleared when it stops.
 */

import { z } from 'zod';

export const NoticeSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((t) => !/[\u0000-\u001f\u007f-\u009f]/.test(t), 'Notice text must be plain text without control characters.'),
  tone: z.enum(['info', 'success', 'warning', 'error']).optional().default('info'),
  /** Who sees it: 'user' or a permission (default settings:manage). */
  capability: z
    .string()
    .regex(/^(?:user|[a-z0-9_-]+(?::[a-z0-9_./-]+)+)$/i)
    .max(100)
    .transform((c) => c.toLowerCase())
    .optional()
    .default('settings:manage'),
});

const NOTICE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const MAX_PER_PLUGIN = 5;

export interface PluginNotice {
  plugin: string;
  id: string;
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
  capability: string;
}

const GLOBAL_KEY = '__mayo_plugin_notices__';
const g = globalThis as unknown as Record<string, Map<string, PluginNotice> | undefined>;
const notices: Map<string, PluginNotice> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, PluginNotice>());

export function setPluginNotice(plugin: string, id: unknown, input: unknown): PluginNotice {
  if (typeof id !== 'string' || !NOTICE_ID.test(id)) throw new Error(`Invalid notice id "${String(id)}".`);
  const parsed = NoticeSchema.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid notice: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  const key = `${plugin}/${id}`;
  if (!notices.has(key) && [...notices.values()].filter((n) => n.plugin === plugin).length >= MAX_PER_PLUGIN) {
    throw new Error(`At most ${MAX_PER_PLUGIN} notices per plugin.`);
  }
  const notice: PluginNotice = { plugin, id, ...parsed.data };
  notices.set(key, notice);
  // A copy: the caller mutating its result must not rewrite the stored notice.
  return { ...notice };
}

export function clearPluginNotice(plugin: string, id: unknown): boolean {
  if (typeof id !== 'string' || !NOTICE_ID.test(id)) return false;
  return notices.delete(`${plugin}/${id}`);
}

export function clearPluginNotices(plugin: string): void {
  for (const [key, n] of notices) if (n.plugin === plugin) notices.delete(key);
}

/** Notices this viewer may see. */
export function noticesFor(viewer: { roleId: string; permissions: string[] }): PluginNotice[] {
  return [...notices.values()]
    .filter((n) => n.capability === 'user' || viewer.roleId === 'super-admin' || viewer.permissions.includes(n.capability))
    .map((n) => ({ ...n }));
}
