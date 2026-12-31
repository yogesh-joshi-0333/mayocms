/**
 * @module services/plugins/plugin-services.ts
 * @description Services: how one plugin uses another plugin's data without touching its tables.
 *
 * The owner declares `provides.services` in plugin.json and answers with `ctx.services.provide(name, handler)`.
 * Another plugin asks with `ctx.services.call('<owner>/<name>', query)` and needs the permission
 * `services:<owner>/<name>`, which the admin approves. The owner decides what it shows and checks every
 * query. The answer is copied as plain JSON; it is null when the owner is off or its handler failed.
 */

import { pluginEngine } from './plugin-engine.js';
import { plainJson } from './theme-data.js';

export const SERVICE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_QUERY_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 256 * 1024;

/** ':' keeps it apart from hook names: no plugin can listen to it with a `hooks:` permission. */
export const serviceFilterName = (owner: string, name: string) => `service:${owner}:${name}`;

/** `caller` is the asking plugin; the owner's handler gets it as `plugin`. */
const OWNER_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export async function callPluginService(caller: string, fullName: string, query: unknown): Promise<unknown> {
  // Exactly "<owner>/<name>": extra segments used to be silently dropped, so a
  // call approved as one service could be answered by another.
  const parts = typeof fullName === 'string' ? fullName.split('/') : [];
  if (parts.length !== 2 || !OWNER_SLUG.test(parts[0]!) || !SERVICE_NAME.test(parts[1]!)) {
    throw new Error(`services.call: "${String(fullName)}" is not a service name such as "my-shop/orders".`);
  }
  const [owner, name] = parts as [string, string];
  const safeQuery = plainJson(query ?? {}, MAX_QUERY_BYTES);
  if (!safeQuery || typeof safeQuery !== 'object' || Array.isArray(safeQuery)) {
    throw new Error(`services.call: the query must be an object of at most ${MAX_QUERY_BYTES} bytes.`);
  }
  const out = await pluginEngine.filters.apply<unknown>(serviceFilterName(owner, name), null, { query: safeQuery, plugin: caller });
  const answer = plainJson(out ?? null, MAX_ANSWER_BYTES);
  if (answer === undefined) {
    throw new Error(`services.call: the answer of "${fullName}" is not plain JSON of at most ${MAX_ANSWER_BYTES} bytes.`);
  }
  return answer;
}
