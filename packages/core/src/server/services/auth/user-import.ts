/**
 * @module services/auth/user-import.ts
 * @description Bulk user import, invite-only: every imported account starts
 * pending with an unknown random password and a 7-day set-your-password link,
 * exactly like a single invitation. Passwords, hashes, status and other
 * credential fields are refused per row, never imported.
 */

import { plainValidationMessage } from '../../http/validation-message.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { roles, siteSettings, users } from '../../db/schema.js';
import { hashPassword } from './password.js';
import { createInvite } from './password-reset.js';
import { canAssignRole, type RoleCaller } from './role-rules.js';
import { pluginEngine } from '../plugins/plugin-engine.js';

export const MAX_IMPORT_USERS = 100;

const RowSchema = z.object({
  email: z.string().trim().max(254).email(),
  username: z
    .string()
    .trim()
    .min(3)
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -')
    .optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
  roleId: z.string().trim().min(1).max(40),
});

const ALLOWED_KEYS = new Set(['email', 'username', 'displayName', 'roleId']);

/**
 * Names an import must not hand out (they read as the site itself). A derived
 * name gets a `-user` suffix instead; a name asked for by the row is refused.
 */
const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'support', 'official', 'security', 'api', 'login',
  'register', 'setup', 'system', 'root', 'mayo', 'help', 'info', 'webmaster',
]);

export interface ImportRowResult {
  email: string;
  status: 'created' | 'would-create' | 'skipped' | 'error';
  code?: string;
  message?: string;
  username?: string;
  roleId?: string;
  emailed?: boolean;
  inviteLink?: string;
}

export interface ImportUsersResult {
  dryRun: boolean;
  created: number;
  skipped: number;
  errors: number;
  rows: ImportRowResult[];
}

async function emailTaken(db: MayoDB, email: string): Promise<boolean> {
  return Boolean(
    await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`))
  );
}

async function usernameTaken(db: MayoDB, username: string): Promise<boolean> {
  return Boolean(
    await execGet(
      db.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
    )
  );
}

/** Username from the email's local part, made unique; reserved names gain `-user`. */
async function deriveUsername(db: MayoDB, email: string, seen: Set<string>): Promise<string> {
  const local = (email.split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 26) || 'user';
  let base = local.length >= 3 ? local : `${local}user`;
  if (RESERVED_USERNAMES.has(base.toLowerCase())) base = `${base}-user`;
  let username = base;
  for (let n = 2; seen.has(username.toLowerCase()) || (await usernameTaken(db, username)); n++) {
    username = `${base}${n}`;
  }
  return username;
}

export async function importUsers(
  db: MayoDB,
  caller: RoleCaller & { displayName?: string },
  input: unknown[],
  options: { dryRun: boolean; siteUrl: string }
): Promise<ImportUsersResult> {
  const rows: ImportRowResult[] = [];
  const seenEmails = new Set<string>();
  const seenUsernames = new Set<string>();
  const roleChecks = new Map<string, { exists: boolean; assignable: boolean }>();
  const siteName = options.dryRun
    ? undefined
    : (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;

  for (const raw of input) {
    const rawEmail =
      raw && typeof raw === 'object' && typeof (raw as { email?: unknown }).email === 'string'
        ? ((raw as { email: string }).email.trim().toLowerCase().slice(0, 254))
        : '';
    const fail = (status: 'skipped' | 'error', code: string, message: string) =>
      rows.push({ email: rawEmail, status, code, message });

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('error', 'VALIDATION_ERROR', 'Each row must be an object with email and roleId.');
      continue;
    }
    const unsupported = Object.keys(raw).filter((key) => !ALLOWED_KEYS.has(key));
    if (unsupported.length > 0) {
      fail(
        'error',
        'UNSUPPORTED_FIELD',
        `Import never takes ${unsupported.join(', ')}: accounts are invited and choose their own password.`
      );
      continue;
    }
    const parsed = RowSchema.safeParse(raw);
    if (!parsed.success) {
      fail('error', 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid row.'));
      continue;
    }
    const email = parsed.data.email.toLowerCase();
    if (seenEmails.has(email)) {
      fail('skipped', 'DUPLICATE_IN_IMPORT', 'This email appears earlier in the import.');
      continue;
    }
    if (await emailTaken(db, email)) {
      fail('skipped', 'USER_ALREADY_EXISTS', 'A user with that email already exists.');
      continue;
    }
    let username = parsed.data.username;
    if (username !== undefined) {
      if (RESERVED_USERNAMES.has(username.toLowerCase())) {
        fail('error', 'RESERVED_USERNAME', 'That username is reserved for the site itself.');
        continue;
      }
      if (seenUsernames.has(username.toLowerCase())) {
        fail('skipped', 'DUPLICATE_IN_IMPORT', 'This username appears earlier in the import.');
        continue;
      }
      if (await usernameTaken(db, username)) {
        fail('skipped', 'USER_ALREADY_EXISTS', 'A user with that username already exists.');
        continue;
      }
    }
    let roleCheck = roleChecks.get(parsed.data.roleId);
    if (!roleCheck) {
      const exists = Boolean(await execGet(db.select().from(roles).where(eq(roles.id, parsed.data.roleId))));
      const assignable = exists && (await canAssignRole(db, caller, parsed.data.roleId)).ok;
      roleCheck = { exists, assignable };
      roleChecks.set(parsed.data.roleId, roleCheck);
    }
    if (!roleCheck.exists) {
      fail('error', 'ROLE_NOT_FOUND', `Role '${parsed.data.roleId}' does not exist.`);
      continue;
    }
    if (!roleCheck.assignable) {
      fail('error', 'PRIVILEGE_ESCALATION', 'You cannot assign a role with permissions you do not hold.');
      continue;
    }
    username ??= await deriveUsername(db, email, seenUsernames);
    seenEmails.add(email);
    seenUsernames.add(username.toLowerCase());
    const displayName = parsed.data.displayName || username;

    if (options.dryRun) {
      rows.push({ email, status: 'would-create', username, roleId: parsed.data.roleId });
      continue;
    }
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    await execRun(
      db.insert(users).values({
        id,
        username,
        email,
        // Unknown random password: the account can't be used until the invite link sets one.
        passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
        displayName,
        roleId: parsed.data.roleId,
        status: 'pending',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
    );
    void pluginEngine.hooks.emit('user_register', { userId: id, username, email, roleId: parsed.data.roleId });
    const { emailed, link } = await createInvite(db, { id, email, displayName }, {
      siteUrl: options.siteUrl,
      siteName,
      invitedBy: caller.displayName,
    });
    rows.push({
      email,
      status: 'created',
      username,
      roleId: parsed.data.roleId,
      emailed,
      ...(emailed ? {} : { inviteLink: link }),
    });
  }

  return {
    dryRun: options.dryRun,
    created: rows.filter((r) => r.status === 'created' || r.status === 'would-create').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
    errors: rows.filter((r) => r.status === 'error').length,
    rows,
  };
}
