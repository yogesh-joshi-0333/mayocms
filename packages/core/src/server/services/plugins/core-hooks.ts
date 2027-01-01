/**
 * @module services/plugins/core-hooks.ts
 * @description Fires core action hooks (WordPress names where the meaning is the same) after a change
 * has succeeded. Fire-and-forget: a slow or failing plugin never delays or breaks the request.
 * Payloads are plain JSON with ids and names only: never passwords, tokens, emails of other users
 * or secret settings. Plugins listen with `ctx.hooks.on(name, fn)` and the `hooks:<name>` permission.
 */

import { z } from 'zod';
import { pluginEngine } from './plugin-engine.js';

const id = z.string();
const nullableId = id.nullable();
const term = z.object({ termId: id, taxonomy: z.string(), slug: z.string(), name: z.string().optional(), parentId: nullableId.optional() });

/** Payload schemas for every hook fired through `fireHook`. Checked in the test env (see below). */
export const HOOK_SCHEMAS: Record<string, z.ZodType> = {
  plugins_loaded: z.object({}).strict(),
  page_view: z.object({ path: z.string(), referrerHost: z.string().nullable(), country: z.string().nullable() }),
  created_term: term,
  delete_term: term,
  comment_post: z.object({ commentId: id, postId: id, status: z.string(), authorName: z.string(), userId: nullableId, parentId: nullableId, content: z.string() }),
  transition_comment_status: z.object({ commentId: id, postId: id, oldStatus: z.string(), newStatus: z.string() }),
  delete_comment: z.object({ commentId: id, postId: id }),
  edit_comment: z.object({ commentId: id, postId: id, status: z.string(), authorName: z.string(), content: z.string() }),
  profile_update: z.object({ userId: id, username: z.string(), displayName: z.string(), roleId: id, status: z.string() }),
  set_user_role: z.object({ userId: id, oldRole: z.string(), newRole: z.string() }),
  delete_user: z.object({ userId: id, roleId: id }),
  password_reset: z.object({ userId: id }),
  wp_login_failed: z.object({ reason: z.string(), ip: z.string() }),
  delete_attachment: z.object({ mediaId: id }),
  form_submitted: z.object({ form: z.string(), submissionId: id, fields: z.record(z.string(), z.unknown()) }),
  updated_option: z.object({ keys: z.array(z.string()) }),
  job_failed: z.object({ jobId: id, type: z.string(), attempts: z.number(), dead: z.boolean(), error: z.string() }),
  wp_mail_failed: z.object({ subject: z.string(), error: z.string() }),
  privacy_erase: z.object({ email: z.string(), userId: nullableId }),
  consent_changed: z.object({ choice: z.enum(['accepted', 'declined', 'reset', 'custom']) }),
};

/** Schema checks run only under tests (NODE_ENV=test / vitest) so production never pays or throws. */
const VALIDATE = process.env.NODE_ENV === 'test';


export function fireHook(name: string, payload: Record<string, unknown>): void {
  if (VALIDATE) {
    const schema = HOOK_SCHEMAS[name];
    if (!schema) throw new Error(`fireHook: no payload schema registered for "${name}"`);
    const r = schema.safeParse(payload);
    if (!r.success) throw new Error(`fireHook: bad payload for "${name}": ${r.error.message}`);
  }
  void pluginEngine.hooks.emit(name, payload).catch(() => undefined);
}
