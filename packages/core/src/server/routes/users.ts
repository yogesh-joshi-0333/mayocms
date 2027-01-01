/**
 * @module routes/users.ts
 * @description User & Role management CRUD endpoints (/api/v1/users).
 *
 * Related: TASK-205, FR-AUTH-002
 */

import { listAudit, recordAudit, auditActorNames, ensureAuditPermission } from '../services/audit/audit-log-service.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { randomUUID, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { and, asc, count, desc, eq, ne, or, sql, inArray, isNull, gte, lt } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, schemaFor } from '../db/client.js';
import { getSessionCookieName, hashSessionToken, listUserSessions, revokeUserSession, truncateIp } from '../services/auth/auth-service.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';

import { permissions, rolePermissions, roles, siteSettings, users } from '../db/schema.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import {
  canAssignRole,
  canEditRole,
  canModifyTargetUser,
  checkAddedPermissions,
} from '../services/auth/role-rules.js';
import { hashPassword } from '../services/auth/password.js';
import { changeEmail, createInvite, NewPasswordSchema, requestPasswordReset } from '../services/auth/password-reset.js';
import { notifyCredentialChange } from '../services/auth/credential-notice.js';
import { getMfaRequiredRoles, resetMfaPolicyCache } from '../services/auth/mfa-policy.js';
import { clearTotpFailures, disableTotp, isTotpEnabled } from '../services/auth/totp-service.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getEnvConfig } from '../config/env.js';

import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { deleteMemberLevels } from '../services/plugins/plugin-members.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { sendPagedItems, setPaginationLinks } from '../http/respond.js';
import { applyFields, paginationMeta, parseListQuery, sendListQueryError } from '../http/list-query.js';
import { answerNotModified, etagOf, ifMatchFailed } from '../http/etag.js';

import { plainValidationMessage } from '../http/validation-message.js';
import { erasePersonalData, exportPersonalData, PrivacyError } from '../services/privacy/personal-data.js';
import { isReservedUsername, RESERVED_USERNAME_MESSAGE } from '../services/auth/reserved-usernames.js';
import { clearLoginLockout, pausedSignIns } from '../services/auth/login-lockout.js';
import { importUsers, MAX_IMPORT_USERS } from '../services/auth/user-import.js';

const InviteUserSchema = z.object({
  email: z.string().trim().max(254).email(),
  displayName: z.string().trim().max(100).optional(),
  roleId: z.string().trim().min(1),
}).strict();

const CreateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
  email: z.string().trim().max(254).email(),
  displayName: z.string().trim().min(1).max(100),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/[a-z]/, 'Password must include a lowercase letter')
    .regex(/[A-Z]/, 'Password must include an uppercase letter')
    .regex(/[0-9]/, 'Password must include a number'),
  roleId: z.string().min(1).max(40),
  status: z.enum(['active', 'suspended', 'pending']).optional().default('active'),
}).strict();

const UpdateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -')
    .optional(),
  email: z.string().trim().max(254).email().optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
  roleId: z.string().min(1).max(40).optional(),
  status: z.enum(['active', 'suspended', 'pending']).optional(),
  password: NewPasswordSchema.optional(),
}).strict();

const BUILT_IN_ROLE_IDS = new Set([
  'super-admin',
  'admin',
  'editor',
  'author',
  'contributor',
  'subscriber',
]);

const CreateRoleSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Role ID may only contain lowercase letters, numbers, and single hyphens between them')
    .optional(),
  name: z.string().trim().min(1, 'Role name is required').max(60),
  description: z.string().trim().max(200).optional().default(''),
  permissions: z.array(z.string().trim().min(1)).optional().default([]),
}).strict();

const UpdateRoleSchema = z.object({
  name: z.string().trim().min(1, 'Role name is required').max(60).optional(),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string().trim().min(1)).optional(),
}).strict();

// Names that would impersonate the site itself or collide with its own
// addresses. An account that already holds one keeps it; a rename may not
// newly take one.
const RESERVED_USERNAMES = new Set([
  'admin', 'administrator', 'api', 'login', 'logout', 'register', 'setup',
  'support', 'official', 'security', 'system', 'root', 'mayo', 'wordpress',
]);

function slugifyRoleId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Role names read the same ignoring case and repeated spaces ("Site  Editor" = "site editor"). */
function normalizeRoleName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The other role already using this name, if any: two roles with one name confuse every picker. */
async function roleNameClash(db: ReturnType<typeof getDatabase>['db'], name: string, exceptId?: string) {
  const wanted = normalizeRoleName(name);
  const all = await execAll(db.select({ id: roles.id, name: roles.name }).from(roles));
  return all.find((r) => r.id !== exceptId && normalizeRoleName(r.name) === wanted);
}


function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({
    success: false,
    error: { code, message, httpStatus: status },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

function sendOk(res: Response, data: unknown, status = 200): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(status).json({
    success: true,
    data,
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

/** One role in an import file, in the shape the roles export writes. */
const ImportRoleSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Role ID may only contain lowercase letters, numbers, and single hyphens')
      .optional(),
    name: z.string().trim().min(1, 'Role name is required').max(60),
    description: z.string().trim().max(200).optional().default(''),
    // Written by the export; read here only so an export file imports as it is.
    // Whether a role is built in is decided by this site, never by the file.
    builtIn: z.boolean().optional(),
    permissions: z.array(z.string().trim().min(1).max(80)).max(200).optional().default([]),
  })
  .strict();

const ImportRolesSchema = z
  .object({
    roles: z.array(ImportRoleSchema).min(1).max(50),
    dryRun: z.boolean().optional().default(false),
    overwrite: z.boolean().optional().default(false),
  })
  .strict();

const BulkAvailabilitySchema = z
  .object({
    usernames: z
      .array(z.string().trim().regex(/^[a-zA-Z0-9_-]{3,30}$/, 'Username may only contain letters, numbers, _ and -, 3-30 characters'))
      .max(100)
      .optional()
      .default([]),
    emails: z.array(z.string().trim().max(254).email()).max(100).optional().default([]),
  })
  .strict();


function sendUsersOk(res: Response, data: unknown): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
}

const ValidateRoleSchema = z
  .object({
    id: z.string().trim().min(2).max(40).regex(/^[a-z0-9-]+$/).optional(),
    name: z.string().trim().min(1).max(60),
    permissions: z.array(z.string().trim().min(1).max(100)).max(200).optional().default([]),
    description: z.string().trim().max(300).optional().nullable(),
  })
  .strict();

function sendUsersError(res: Response, status: number, code: string, message: string, details?: unknown): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(status).json({
    success: false,
    error: { code, message, ...(details === undefined ? {} : { details }), httpStatus: status },
    meta: { timestamp: new Date().toISOString(), version: API_VERSION },
  });
}

const ValidateUserSchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(3)
      .max(30)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
    email: z.string().trim().max(254).email(),
    displayName: z.string().trim().min(1).max(100),
    roleId: z.string().trim().min(1).max(40),
    status: z.enum(['active', 'suspended', 'pending']).optional().default('active'),
  })
  .strict();

const TransferContentSchema = z.object({ toUserId: z.string().trim().min(1).max(100) }).strict();


function noQuery(req: Request, res: Response, what: string): boolean {
  if (Object.keys(req.query).length === 0) return true;
  sendUsersError(res, 400, 'VALIDATION_ERROR', `${what} takes no query options.`);
  return false;
}

const RolePreviewSchema = z.object({ roleId: z.string().trim().min(1).max(40) }).strict();

const BulkValidateItemSchema = z
  .object({
    username: z.string().trim().min(3).max(30).regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
    email: z.string().trim().max(254).email(),
    displayName: z.string().trim().min(1).max(100),
    roleId: z.string().trim().min(1).max(40),
    status: z.enum(['active', 'suspended', 'pending']).optional().default('active'),
  })
  .strict();

const BulkValidateSchema = z.object({ items: z.array(z.unknown()).min(1).max(50) }).strict();

export function usersRouter(): Router {
  const router = Router();
  // Names, email addresses and roles of every account: never cached.
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // Sites made before audit:read existed: the role screens must know it.
  router.use('/roles', (_req, _res, next) => {
    ensureAuditPermission(getDatabase(getDbPath())).then(() => next(), next);
  });

  router.use('/permissions', (_req, _res, next) => {
    ensureAuditPermission(getDatabase(getDbPath())).then(() => next(), next);
  });

  /**
   * GET /api/v1/users/duplicates
   * Accounts whose username or email clash when letter case is ignored
   * (older or imported rows can do this; sign-in lookup is case-insensitive,
   * so these are the rows an admin should merge or rename by hand).
   */
  router.get('/export', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const cell = (value: unknown): string => {
      let text = value === null || value === undefined ? '' : String(value);
      if (/^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    };
    const lines = ['id,username,email,displayName,roleId,status,createdAt,updatedAt'];
    let exported = 0;
    for (let offset = 0; ; offset += 500) {
      const page = await execAll(
        db
          .select({
            id: users.id,
            username: users.username,
            email: users.email,
            displayName: users.displayName,
            roleId: users.roleId,
            status: users.status,
            createdAt: users.createdAt,
            updatedAt: users.updatedAt,
          })
          .from(users)
          .orderBy(asc(users.createdAt), asc(users.id))
          .limit(500)
          .offset(offset)
      );
      for (const u of page) {
        lines.push([u.id, u.username, u.email, u.displayName, u.roleId, u.status, u.createdAt, u.updatedAt].map(cell).join(','));
        exported += 1;
      }
      if (page.length < 500) break;
    }
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: 'user.exported',
      targetType: 'user',
      targetId: req.userSession!.user.id,
      details: { count: exported },
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="users.csv"');
    res.status(200).send(`${lines.join('\n')}\n`);
  });

  router.post('/:id/unlock', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { db } = getDatabase(getDbPath());
    const target = await execGet(
      db
        .select({ id: users.id, username: users.username, email: users.email, roleId: users.roleId })
        .from(users)
        .where(eq(users.id, String(req.params.id)))
    );
    if (!target) {
      res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!targetCheck.ok) {
      res.status(targetCheck.status ?? 403).json({
        success: false,
        error: {
          code: targetCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: targetCheck.message ?? 'You cannot unlock this account.',
          httpStatus: targetCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    await clearLoginLockout(target);
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: 'user.unlocked',
      targetType: 'user',
      targetId: target.id,
      details: { username: target.username },
    });
    res.status(200).json({
      success: true,
      data: { unlocked: true, username: target.username },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/duplicates', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (!noQuery(req, res, 'This list')) return;
    const { db } = getDatabase(getDbPath());
    const accounts = await execAll(
      db
        .select({
          id: users.id,
          username: users.username,
          email: users.email,
          displayName: users.displayName,
          roleId: users.roleId,
          status: users.status,
        })
        .from(users),
    );
    const items: Array<{ field: 'username' | 'email'; value: string; users: typeof accounts }> = [];
    const involved = new Set<string>();
    for (const field of ['username', 'email'] as const) {
      const byValue = new Map<string, typeof accounts>();
      for (const account of accounts) {
        const value = account[field].trim().toLowerCase();
        const group = byValue.get(value) ?? [];
        group.push(account);
        byValue.set(value, group);
      }
      for (const [value, group] of [...byValue.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (group.length < 2) continue;
        const sorted = [...group].sort((a, b) => a.username.localeCompare(b.username) || a.id.localeCompare(b.id));
        for (const account of sorted) involved.add(account.id);
        items.push({ field, value, users: sorted });
      }
    }
    sendUsersOk(res, { items, groupCount: items.length, accountCount: involved.size, totalUsers: accounts.length });
  });

  /**
   * GET /api/v1/users/roles/:id/delete-preview
   * What deleting this role would involve, before anyone confirms: who is
   * in it (by status), what it grants, and the blockers deletion would hit.
   */
  router.get('/roles/:id/delete-preview', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (!noQuery(req, res, 'This preview')) return;
    const roleId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const role = await execGet(db.select().from(roles).where(eq(roles.id, roleId)));
    if (!role) {
      sendUsersError(res, 404, 'ROLE_NOT_FOUND', `Role '${roleId}' not found.`);
      return;
    }
    const [members, grants] = await Promise.all([
      execAll(db.select({ status: users.status }).from(users).where(eq(users.roleId, roleId))),
      execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, roleId))),
    ]);
    const usersByStatus = { active: 0, suspended: 0, pending: 0 };
    for (const member of members) {
      if (member.status === 'active' || member.status === 'suspended' || member.status === 'pending') usersByStatus[member.status] += 1;
    }
    const blockers: string[] = [];
    if (role.isSystem || BUILT_IN_ROLE_IDS.has(roleId)) blockers.push('SYSTEM_ROLE');
    if (members.length > 0) blockers.push('ROLE_IN_USE');
    const editCheck = await canEditRole(db, req.userSession!.user, roleId);
    if (!editCheck.ok) blockers.push(editCheck.code ?? 'PRIVILEGE_ESCALATION');
    const permissionIds = grants.map((g) => g.permissionId).sort();
    sendUsersOk(res, {
      role: { id: role.id, name: role.name, description: role.description, isSystem: Boolean(role.isSystem), createdAt: role.createdAt },
      userCount: members.length,
      usersByStatus,
      permissionCount: permissionIds.length,
      permissions: permissionIds,
      blockers,
      needsReassign: members.length > 0,
      deletable: blockers.length === 0,
    });
  });

  /**
   * GET /api/v1/users/permissions/:id/roles
   * The roles that grant one permission, with how many accounts sit in
   * each, so an admin can see who would lose it if a role changed.
   */
  router.get('/permissions/:id/roles', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (!noQuery(req, res, 'This list')) return;
    const permissionId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const permission = await execGet(db.select().from(permissions).where(eq(permissions.id, permissionId)));
    if (!permission) {
      sendUsersError(res, 404, 'PERMISSION_NOT_FOUND', `Permission '${permissionId}' not found.`);
      return;
    }
    const [grants, allRoles, accounts] = await Promise.all([
      execAll(db.select({ roleId: rolePermissions.roleId }).from(rolePermissions).where(eq(rolePermissions.permissionId, permissionId))),
      execAll(db.select().from(roles)),
      execAll(db.select({ roleId: users.roleId, status: users.status }).from(users)),
    ]);
    const roleById = new Map(allRoles.map((r) => [r.id, r]));
    const items = grants
      .map((g) => {
        const members = accounts.filter((a) => a.roleId === g.roleId);
        const role = roleById.get(g.roleId);
        return {
          roleId: g.roleId,
          name: role?.name ?? g.roleId,
          isSystem: Boolean(role?.isSystem),
          userCount: members.length,
          activeUserCount: members.filter((m) => m.status === 'active').length,
        };
      })
      .sort((a, b) => a.roleId.localeCompare(b.roleId));
    sendUsersOk(res, {
      permission: { id: permission.id, description: permission.description },
      items,
      roleCount: items.length,
      totalUsers: items.reduce((n, r) => n + r.userCount, 0),
    });
  });

  /**
   * POST /api/v1/users/:id/role-preview { roleId }
   * The permission change a role move would make (gained, lost, kept) and
   * whether it is allowed, without applying it: the edit form can warn
   * before saving, including the last-super-admin guard.
   */
  router.post('/:id/role-preview', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = RolePreviewSchema.safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give roleId, the role to preview.');
      return;
    }
    const userId = String(req.params.id);
    const { roleId } = parsed.data;
    const { db } = getDatabase(getDbPath());
    const user = await execGet(
      db
        .select({ id: users.id, username: users.username, roleId: users.roleId, status: users.status })
        .from(users)
        .where(eq(users.id, userId)),
    );
    if (!user) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))))) {
      sendUsersError(res, 400, 'ROLE_NOT_FOUND', `Role '${roleId}' does not exist.`);
      return;
    }
    const grants = await execAll(db.select().from(rolePermissions));
    const permsOf = (id: string) => new Set(grants.filter((g) => g.roleId === id).map((g) => g.permissionId));
    const from = permsOf(user.roleId);
    const to = permsOf(roleId);
    const blockers: string[] = [];
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, user.roleId);
    if (!targetCheck.ok) blockers.push(targetCheck.code ?? 'PRIVILEGE_ESCALATION');
    const assignCheck = await canAssignRole(db, req.userSession!.user, roleId);
    if (!assignCheck.ok && !blockers.includes(assignCheck.code ?? '')) blockers.push(assignCheck.code ?? 'PRIVILEGE_ESCALATION');
    if (user.roleId === 'super-admin' && user.status === 'active' && roleId !== 'super-admin') {
      const other = await execGet(
        db.select({ id: users.id }).from(users).where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'), ne(users.id, userId))),
      );
      if (!other) blockers.push('LAST_SUPER_ADMIN');
    }
    sendUsersOk(res, {
      user,
      fromRoleId: user.roleId,
      toRoleId: roleId,
      sameRole: user.roleId === roleId,
      gained: [...to].filter((p) => !from.has(p)).sort(),
      lost: [...from].filter((p) => !to.has(p)).sort(),
      kept: [...from].filter((p) => to.has(p)).sort(),
      blockers,
      allowed: blockers.length === 0,
    });
  });

  /**
   * POST /api/v1/users/validate/bulk { items: [...] }
   * Checks up to 50 new accounts at once (shape, role exists and may be
   * assigned, username/email clash with existing accounts in any letter
   * case or with each other in the batch) and writes nothing, so an
   * import or invite list can be fixed before anyone is created.
   */
  router.post('/validate/bulk', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = BulkValidateSchema.safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give items, a list of 1 to 50 new accounts to check.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const [accounts, allRoles] = await Promise.all([
      execAll(db.select({ username: users.username, email: users.email }).from(users)),
      execAll(db.select({ id: roles.id }).from(roles)),
    ]);
    const takenUsernames = new Set(accounts.map((a) => a.username.trim().toLowerCase()));
    const takenEmails = new Set(accounts.map((a) => a.email.trim().toLowerCase()));
    const roleIds = new Set(allRoles.map((r) => r.id));
    const seenUsernames = new Set<string>();
    const seenEmails = new Set<string>();
    const items = [];
    for (const [index, raw] of parsed.data.items.entries()) {
      const item = BulkValidateItemSchema.safeParse(raw);
      if (!item.success) {
        items.push({
          index,
          valid: false,
          errors: item.error.issues.map((i) => ({ field: i.path.join('.') || 'item', code: 'VALIDATION_ERROR', message: i.message })),
        });
        continue;
      }
      const username = item.data.username;
      const email = item.data.email.toLowerCase();
      const errors: Array<{ field: string; code: string; message: string }> = [];
      if (!roleIds.has(item.data.roleId)) {
        errors.push({ field: 'roleId', code: 'ROLE_NOT_FOUND', message: `Role '${item.data.roleId}' does not exist.` });
      } else {
        const assignCheck = await canAssignRole(db, req.userSession!.user, item.data.roleId);
        if (!assignCheck.ok) {
          errors.push({ field: 'roleId', code: assignCheck.code ?? 'PRIVILEGE_ESCALATION', message: assignCheck.message ?? 'Cannot assign this role.' });
        }
      }
      if (takenUsernames.has(username.toLowerCase())) {
        errors.push({ field: 'username', code: 'USER_ALREADY_EXISTS', message: 'A user with that username already exists.' });
      } else if (seenUsernames.has(username.toLowerCase())) {
        errors.push({ field: 'username', code: 'DUPLICATE_IN_BATCH', message: 'Another account in this list uses that username.' });
      }
      if (takenEmails.has(email)) {
        errors.push({ field: 'email', code: 'USER_ALREADY_EXISTS', message: 'A user with that email already exists.' });
      } else if (seenEmails.has(email)) {
        errors.push({ field: 'email', code: 'DUPLICATE_IN_BATCH', message: 'Another account in this list uses that email.' });
      }
      seenUsernames.add(username.toLowerCase());
      seenEmails.add(email);
      items.push({ index, valid: errors.length === 0, username, email, displayName: item.data.displayName, roleId: item.data.roleId, status: item.data.status, errors });
    }
    const validCount = items.filter((i) => i.valid).length;
    sendUsersOk(res, { items, total: items.length, validCount, invalidCount: items.length - validCount });
  });

  /**
   * GET /api/v1/users/roles
   * Lists all available RBAC roles with their permissions and user counts.
   */
  router.get('/permissions', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase().slice(0, 100) : '';
    const [allPermissions, allRolePerms, usersPerRole] = await Promise.all([
      execAll(db.select().from(permissions)),
      execAll(db.select().from(rolePermissions)),
      execAll(db.select({ roleId: users.roleId, total: count() }).from(users).groupBy(users.roleId)),
    ]);
    const userCountByRole = new Map(usersPerRole.map((row) => [row.roleId, Number(row.total)]));
    const rolesByPermission = new Map<string, string[]>();
    for (const rp of allRolePerms) {
      const list = rolesByPermission.get(rp.permissionId) ?? [];
      list.push(rp.roleId);
      rolesByPermission.set(rp.permissionId, list);
    }
    const items = allPermissions
      .filter((perm) => !search || perm.id.toLowerCase().includes(search) || perm.description.toLowerCase().includes(search))
      .map((perm) => {
        const roleIds = (rolesByPermission.get(perm.id) ?? []).sort();
        return {
          id: perm.id,
          description: perm.description,
          area: perm.id.split(':')[0] ?? perm.id,
          roleCount: roleIds.length,
          roles: roleIds,
          userCount: roleIds.reduce((sum, roleId) => sum + (userCountByRole.get(roleId) ?? 0), 0),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    const groups: { area: string; permissions: typeof items }[] = [];
    for (const item of items) {
      const group = groups.find((g) => g.area === item.area) ?? { area: item.area, permissions: [] as typeof items };
      if (!groups.includes(group)) groups.push(group);
      group.permissions.push(item);
    }
    groups.sort((a, b) => a.area.localeCompare(b.area));
    res.status(200).json({
      success: true,
      data: { groups, total: items.length },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** Shared guard for the admin session routes: user exists + target-rank rule. */
  const sessionTarget = async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const target = await execGet(
      db.select({ id: users.id, username: users.username, roleId: users.roleId }).from(users).where(eq(users.id, String(req.params.id)))
    );
    if (!target) {
      res.status(404).json({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return null;
    }
    const check = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!check.ok) {
      res.status(check.status ?? 403).json({ success: false, error: { code: check.code ?? 'PRIVILEGE_ESCALATION', message: check.message ?? 'Cannot act on this account.', httpStatus: check.status ?? 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return null;
    }
    return { db, target };
  };
  const callerToken = (req: Request): string =>
    (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';

  /** GET /api/v1/users/:id/sessions — a person's live sessions (safe fields, no tokens). */
  router.get('/:id/sessions', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const found = await sessionTarget(req, res);
    if (!found) return;
    const items = await listUserSessions(found.db, found.target.id, callerToken(req));
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: { userId: found.target.id, username: found.target.username, items, total: items.length },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** DELETE /api/v1/users/:id/sessions/:sessionId — sign out one of a person's sessions. */
  router.delete('/:id/sessions/:sessionId', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const found = await sessionTarget(req, res);
    if (!found) return;
    const items = await listUserSessions(found.db, found.target.id, callerToken(req));
    const session = items.find((item) => item.id === String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Session not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    if (session.current) {
      res.status(409).json({ success: false, error: { code: 'SESSION_CURRENT', message: 'This is your current session. Use sign out everywhere in My account instead.', httpStatus: 409 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    await revokeUserSession(found.db, found.target.id, session.id, callerToken(req));
    await recordAudit(found.db, { actorId: req.userSession!.user.id, action: 'user.session_revoked', targetType: 'user', targetId: found.target.id, details: { username: found.target.username } });
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({
      success: true,
      data: { revoked: true, userId: found.target.id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/lookup?username=|email=
   * One account by exact username or email (any letter case), for support
   * and import checks. Exactly one of the two; safe fields only.
   */
  router.get('/lookup', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const keys = Object.keys(req.query);
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : undefined;
    const email = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : undefined;
    if (keys.some((k) => k !== 'username' && k !== 'email') || (username === undefined) === (email === undefined)) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give exactly one of username or email.');
      return;
    }
    if (username !== undefined && !/^[a-zA-Z0-9_-]{3,30}$/.test(username)) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Username may only contain letters, numbers, _ and - (3-30 characters).');
      return;
    }
    if (email !== undefined && !z.string().max(254).email().safeParse(email).success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give a valid email address.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const user = await execGet(
      db
        .select({
          id: users.id,
          username: users.username,
          email: users.email,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          roleId: users.roleId,
          status: users.status,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .where(username !== undefined ? sql`lower(${users.username}) = ${username.toLowerCase()}` : sql`lower(${users.email}) = ${email}`),
    );
    if (!user) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'No account with that username or email.');
      return;
    }
    sendUsersOk(res, { user });
  });

  /**
   * GET /api/v1/users/roles/usage
   * How many accounts each role holds, split by status, and whether a
   * custom role could be deleted (no accounts left).
   */
  router.get('/roles/usage', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const [allRoles, rolePerms, accounts] = await Promise.all([
      execAll(db.select().from(roles)),
      execAll(db.select({ roleId: rolePermissions.roleId }).from(rolePermissions)),
      execAll(db.select({ roleId: users.roleId, status: users.status }).from(users)),
    ]);
    const permCount = new Map<string, number>();
    for (const rp of rolePerms) permCount.set(rp.roleId, (permCount.get(rp.roleId) ?? 0) + 1);
    const byRole = new Map<string, { active: number; suspended: number; pending: number }>();
    for (const a of accounts) {
      const row = byRole.get(a.roleId) ?? { active: 0, suspended: 0, pending: 0 };
      if (a.status === 'active' || a.status === 'suspended' || a.status === 'pending') row[a.status] += 1;
      byRole.set(a.roleId, row);
    }
    const items = allRoles
      .map((r) => {
        const counts = byRole.get(r.id) ?? { active: 0, suspended: 0, pending: 0 };
        const total = counts.active + counts.suspended + counts.pending;
        const builtIn = Boolean(r.isSystem) || BUILT_IN_ROLE_IDS.has(r.id);
        return {
          id: r.id,
          name: r.name,
          builtIn,
          permissionCount: permCount.get(r.id) ?? 0,
          total,
          ...counts,
          deletable: !builtIn && total === 0,
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    sendUsersOk(res, { items, totalUsers: accounts.length });
  });

  /**
   * POST /api/v1/users/roles/validate
   * Checks a new-role form exactly as creation would (id, name clash in
   * any letter case, known permissions, privilege rule) and writes
   * nothing, so the form can warn before saving.
   */
  router.post('/roles/validate', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = ValidateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Invalid role payload.');
      return;
    }
    const roleId = parsed.data.id ?? slugifyRoleId(parsed.data.name);
    if (!roleId || roleId.length < 2 || !/^[a-z0-9-]+$/.test(roleId)) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'The role ID needs at least 2 characters: lowercase letters, numbers and hyphens. Use a longer name.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const allRoles = await execAll(db.select({ id: roles.id, name: roles.name }).from(roles));
    if (BUILT_IN_ROLE_IDS.has(roleId) || allRoles.some((r) => r.id === roleId)) {
      sendUsersError(res, 409, 'ROLE_EXISTS', `Role '${roleId}' already exists.`);
      return;
    }
    if (allRoles.some((r) => r.name.trim().toLowerCase() === parsed.data.name.toLowerCase())) {
      sendUsersError(res, 409, 'ROLE_NAME_EXISTS', 'Another role already uses that name.');
      return;
    }
    const uniquePerms = Array.from(new Set(parsed.data.permissions)).sort();
    const seeded = await execAll(db.select({ id: permissions.id }).from(permissions));
    const valid = new Set(seeded.map((p) => p.id));
    const unknown = uniquePerms.filter((p) => !valid.has(p));
    if (unknown.length > 0) {
      sendUsersError(res, 400, 'INVALID_PERMISSIONS', `Unknown permissions: ${unknown.join(', ')}`);
      return;
    }
    const addedCheck = checkAddedPermissions(req.userSession!.user, uniquePerms);
    if (!addedCheck.ok) {
      sendUsersError(res, addedCheck.status ?? 403, addedCheck.code ?? 'PRIVILEGE_ESCALATION', addedCheck.message ?? 'Privilege escalation denied.');
      return;
    }
    sendUsersOk(res, { valid: true, id: roleId, name: parsed.data.name, description: parsed.data.description, permissions: uniquePerms });
  });

  /**
   * POST /api/v1/users/validate
   * Checks a new-account form (shape, username/email clash in any letter
   * case, role exists and may be assigned) and writes nothing, so the
   * form can warn before saving. No password is accepted or checked here.
   */
  router.post('/validate', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = ValidateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid user input.'));
      return;
    }
    const { db } = getDatabase(getDbPath());
    const email = parsed.data.email.toLowerCase();
    if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, parsed.data.roleId))))) {
      sendUsersError(res, 400, 'ROLE_NOT_FOUND', `Role '${parsed.data.roleId}' does not exist.`);
      return;
    }
    const assignCheck = await canAssignRole(db, req.userSession!.user, parsed.data.roleId);
    if (!assignCheck.ok) {
      sendUsersError(res, assignCheck.status ?? 403, assignCheck.code ?? 'PRIVILEGE_ESCALATION', assignCheck.message ?? 'Cannot assign this role.');
      return;
    }
    if (await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = ${parsed.data.username.toLowerCase()}`))) {
      sendUsersError(res, 409, 'USER_ALREADY_EXISTS', 'A user with that username already exists.', { field: 'username' });
      return;
    }
    if (await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`))) {
      sendUsersError(res, 409, 'USER_ALREADY_EXISTS', 'A user with that email already exists.', { field: 'email' });
      return;
    }
    sendUsersOk(res, {
      valid: true,
      username: parsed.data.username,
      email,
      displayName: parsed.data.displayName,
      roleId: parsed.data.roleId,
      status: parsed.data.status,
    });
  });

  /**
   * GET /api/v1/users/email-domains
   * How many accounts each email domain holds, split by status, busiest
   * first. Domains only; no addresses leave the site in this answer.
   */
  router.get('/email-domains', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (Object.keys(req.query).length > 0) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'This list takes no query options.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const accounts = await execAll(db.select({ email: users.email, status: users.status }).from(users));
    const byDomain = new Map<string, { domain: string; total: number; active: number; suspended: number; pending: number }>();
    for (const a of accounts) {
      const domain = (a.email.split('@').pop() ?? '').trim().toLowerCase() || '(none)';
      const row = byDomain.get(domain) ?? { domain, total: 0, active: 0, suspended: 0, pending: 0 };
      row.total += 1;
      if (a.status === 'active' || a.status === 'suspended' || a.status === 'pending') row[a.status] += 1;
      byDomain.set(domain, row);
    }
    const items = [...byDomain.values()].sort((a, b) => b.total - a.total || a.domain.localeCompare(b.domain));
    sendUsersOk(res, { items, domainCount: items.length, totalUsers: accounts.length });
  });

  /**
   * GET /api/v1/users/permissions/unused
   * Permissions no role grants (for example left behind by a removed
   * plugin), so an admin can see what nothing can currently do.
   */
  router.get('/permissions/unused', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (Object.keys(req.query).length > 0) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'This list takes no query options.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const [all, granted] = await Promise.all([
      execAll(db.select().from(permissions)),
      execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions)),
    ]);
    const used = new Set(granted.map((g) => g.permissionId));
    const items = all
      .filter((p) => !used.has(p.id))
      .map((p) => ({ id: p.id, description: p.description }))
      .sort((a, b) => a.id.localeCompare(b.id));
    sendUsersOk(res, { items, unusedCount: items.length, usedCount: all.length - items.length, totalPermissions: all.length });
  });

  /** Counts of what one account owns and holds, shared by the two routes below. */
  async function ownedCounts(db: ReturnType<typeof getDatabase>['db'], userId: string) {
    const { posts, postRevisions, mediaAssets, sessions, applicationPasswords, passkeys } = schemaFor(db);
    const countRows = async (
      table: typeof posts | typeof postRevisions | typeof mediaAssets | typeof sessions | typeof applicationPasswords | typeof passkeys,
      column: Parameters<typeof eq>[0],
    ) => Number((await execGet(db.select({ n: sql<number>`count(*)` }).from(table).where(eq(column, userId))))?.n ?? 0);
    const [postCount, revisionCount, mediaCount, sessionCount, appPasswordCount, passkeyCount] = await Promise.all([
      countRows(posts, posts.authorId),
      countRows(postRevisions, postRevisions.authorId),
      countRows(mediaAssets, mediaAssets.uploadedBy),
      countRows(sessions, sessions.userId),
      countRows(applicationPasswords, applicationPasswords.userId),
      countRows(passkeys, passkeys.userId),
    ]);
    return {
      owned: { posts: postCount, revisions: revisionCount, media: mediaCount, total: postCount + revisionCount + mediaCount },
      credentials: { sessions: sessionCount, applicationPasswords: appPasswordCount, passkeys: passkeyCount },
    };
  }

  /**
   * GET /api/v1/users/:id/delete-preview
   * What deleting this account would involve, before anyone confirms:
   * owned content, live credentials, and the blockers deletion would hit.
   */
  router.get('/:id/delete-preview', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (Object.keys(req.query).length > 0) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'This preview takes no query options.');
      return;
    }
    const userId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const user = await execGet(
      db
        .select({
          id: users.id,
          username: users.username,
          email: users.email,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
          roleId: users.roleId,
          status: users.status,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .where(eq(users.id, userId)),
    );
    if (!user) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    const { owned, credentials } = await ownedCounts(db, userId);
    const blockers: string[] = [];
    if (req.userSession?.user.id === userId) blockers.push('CANNOT_DELETE_SELF');
    if (user.roleId === 'super-admin' && user.status === 'active') {
      const other = await execGet(
        db.select({ id: users.id }).from(users).where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'), ne(users.id, userId))),
      );
      if (!other) blockers.push('LAST_SUPER_ADMIN');
    }
    if (owned.total > 0) blockers.push('USER_HAS_CONTENT');
    sendUsersOk(res, {
      user,
      owned,
      credentials,
      blockers,
      needsReassign: owned.total > 0,
      deletableWithoutReassign: blockers.length === 0,
    });
  });

  /**
   * POST /api/v1/users/:id/transfer-content { toUserId }
   * Hands this account's posts, revisions and media to another active
   * account, without deleting or changing either account. Audited.
   */
  router.post('/:id/transfer-content', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = TransferContentSchema.safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give toUserId, the account that should own the content.');
      return;
    }
    const userId = String(req.params.id);
    const { toUserId } = parsed.data;
    if (toUserId === userId) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Choose a different account to own the content.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const source = await execGet(db.select({ id: users.id, roleId: users.roleId }).from(users).where(eq(users.id, userId)));
    if (!source) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, source.roleId);
    if (!targetCheck.ok) {
      sendUsersError(res, targetCheck.status ?? 403, targetCheck.code ?? 'PRIVILEGE_ESCALATION', targetCheck.message ?? 'Cannot change this account.');
      return;
    }
    const target = await execGet(db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, toUserId)));
    if (!target) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'The account that should own the content was not found.');
      return;
    }
    if (target.status !== 'active') {
      sendUsersError(res, 409, 'REASSIGN_TARGET_INACTIVE', 'Content can only move to an active account.');
      return;
    }
    const { owned } = await ownedCounts(db, userId);
    const { posts, postRevisions, mediaAssets } = schemaFor(db);
    await execTransaction(db, async (tx) => {
      await execRun(tx.update(posts).set({ authorId: toUserId }).where(eq(posts.authorId, userId)));
      await execRun(tx.update(postRevisions).set({ authorId: toUserId }).where(eq(postRevisions.authorId, userId)));
      await execRun(tx.update(mediaAssets).set({ uploadedBy: toUserId }).where(eq(mediaAssets.uploadedBy, userId)));
    });
    publicRouteCache.invalidateAll();
    await recordAudit(db, {
      actorId: req.userSession!.user.id,
      action: 'user.content_transferred',
      targetType: 'user',
      targetId: userId,
      details: { toUserId, posts: owned.posts, revisions: owned.revisions, media: owned.media },
    });
    sendUsersOk(res, { fromUserId: userId, toUserId, moved: owned });
  });

  /**
   * GET /api/v1/users/roles
   * Lists all available RBAC roles with their permissions and user counts.
   */
  router.get('/roles', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    if (search.length > 100) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Search text is too long (100 characters at most).');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const [allRoles, allRolePerms, usersPerRole, allPermissions] = await Promise.all([
      // Built-in roles first, then by name: the same order on every engine,
      // so the role screens do not shuffle between loads.
      execAll(db.select().from(roles).orderBy(desc(roles.isSystem), asc(roles.name), asc(roles.id))),
      execAll(db.select().from(rolePermissions).orderBy(asc(rolePermissions.permissionId))),
      execAll(db.select({ roleId: users.roleId, total: count() }).from(users).groupBy(users.roleId)),
      execAll(db.select().from(permissions).orderBy(asc(permissions.id))),
    ]);

    const permsByRole = new Map<string, string[]>();
    for (const rp of allRolePerms) {
      const list = permsByRole.get(rp.roleId) ?? [];
      list.push(rp.permissionId);
      permsByRole.set(rp.roleId, list);
    }

    const userCountByRole = new Map(usersPerRole.map((row) => [row.roleId, Number(row.total)]));

    const items = allRoles
      .filter((r) => !search || [r.id, r.name, r.description ?? ''].some((v) => v.toLowerCase().includes(search)))
      .map((r) => ({
        ...r,
        permissions: permsByRole.get(r.id) ?? [],
        userCount: userCountByRole.get(r.id) ?? 0,
      }));

    sendPagedItems(req, res, items, { defaultLimit: 500, extra: { availablePermissions: allPermissions } });
  });

  /**
   * GET /api/v1/users/roles/:id
   * One role with its permissions and user count.
   */
  router.get('/roles/compare', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';
    if (!from || !to || from.length > 40 || to.length > 40) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Give both role ids: ?from=<roleId>&to=<roleId>.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const side = async (id: string) => {
      const role = await execGet(db.select().from(roles).where(eq(roles.id, id)));
      if (!role) return null;
      const perms = await execAll(
        db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, id))
      );
      const [countRow] = await execAll(db.select({ total: count() }).from(users).where(eq(users.roleId, id)));
      return { id: role.id, name: role.name, userCount: Number(countRow?.total ?? 0), permissions: perms.map((x) => x.permissionId).sort() };
    };
    const [a, b] = await Promise.all([side(from), side(to)]);
    if (!a || !b) {
      sendError(res, 404, 'ROLE_NOT_FOUND', `Role '${!a ? from : to}' not found.`);
      return;
    }
    const inA = new Set(a.permissions);
    const inB = new Set(b.permissions);
    res.status(200).json({
      success: true,
      data: {
        from: a,
        to: b,
        onlyFrom: a.permissions.filter((x) => !inB.has(x)),
        onlyTo: b.permissions.filter((x) => !inA.has(x)),
        common: a.permissions.filter((x) => inB.has(x)),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });


  /**
   * GET /api/v1/users/roles/export
   * Every role with its permissions as a downloadable JSON file (no people in it),
   * for moving a role setup to another site or keeping a copy. Keep ahead of any
   * GET /roles/:id single read, or it is shadowed.
   */
  router.get('/roles/export', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const [allRoles, allRolePerms] = await Promise.all([
      execAll(db.select().from(roles).orderBy(asc(roles.id))),
      execAll(db.select().from(rolePermissions)),
    ]);
    const permsByRole = new Map<string, string[]>();
    for (const rp of allRolePerms) {
      const list = permsByRole.get(rp.roleId) ?? [];
      list.push(rp.permissionId);
      permsByRole.set(rp.roleId, list);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="mayo-roles.json"');
    res.status(200).json({
      success: true,
      data: {
        exportedAt: new Date().toISOString(),
        roles: allRoles.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description ?? '',
          builtIn: BUILT_IN_ROLE_IDS.has(r.id),
          permissions: [...(permsByRole.get(r.id) ?? [])].sort(),
        })),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });


  /**
   * GET /api/v1/users/roles/matrix
   * The whole permission-by-role picture in one answer: every permission
   * with the roles granting it, and every role with its permission count.
   */
  router.get('/roles/matrix', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (!noQuery(req, res, 'This list')) return;
    const { db } = getDatabase(getDbPath());
    const [allRoles, allPermissions, links, usersPerRole] = await Promise.all([
      execAll(db.select().from(roles)),
      execAll(db.select().from(permissions)),
      execAll(db.select().from(rolePermissions)),
      execAll(db.select({ roleId: users.roleId, total: count() }).from(users).groupBy(users.roleId)),
    ]);
    const userCountByRole = new Map(usersPerRole.map((row) => [row.roleId, Number(row.total)]));
    const grantedBy = new Map<string, string[]>();
    const perRole = new Map<string, number>();
    for (const link of links) {
      const list = grantedBy.get(link.permissionId) ?? [];
      list.push(link.roleId);
      grantedBy.set(link.permissionId, list);
      perRole.set(link.roleId, (perRole.get(link.roleId) ?? 0) + 1);
    }
    const roleRows = allRoles
      .map((r) => ({ id: r.id, name: r.name, isSystem: Boolean(r.isSystem), userCount: userCountByRole.get(r.id) ?? 0, permissionCount: perRole.get(r.id) ?? 0 }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const permissionRows = allPermissions
      .map((p) => {
        const granting = [...(grantedBy.get(p.id) ?? [])].sort();
        return { id: p.id, description: p.description, grantedBy: granting, roleCount: granting.length };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    sendUsersOk(res, {
      roles: roleRows,
      permissions: permissionRows,
      roleCount: roleRows.length,
      permissionCount: permissionRows.length,
    });
  });


  /** One role as the API answers it; the ETag/If-Match version of a role (task 141). */
  async function roleDto(db: ReturnType<typeof getDatabase>['db'], id: string) {
    const role = await execGet(db.select().from(roles).where(eq(roles.id, id)));
    if (!role) return null;
    const [perms, counted] = await Promise.all([
      execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, id))),
      execAll(db.select({ total: count() }).from(users).where(eq(users.roleId, id))),
    ]);
    return { ...role, permissions: perms.map((p) => p.permissionId).sort(), userCount: Number(counted[0]?.total ?? 0) };
  }

  /** True when a stale If-Match was answered 412 and the write must not happen. */
  async function roleIfMatchStale(req: Request, res: Response, db: ReturnType<typeof getDatabase>['db'], id: string): Promise<boolean> {
    if (!req.header('if-match')) return false;
    const current = await roleDto(db, id);
    if (!current || !ifMatchFailed(req, current)) return false;
    res.set('ETag', etagOf(current));
    res.status(412).json({
      success: false,
      error: { code: 'PRECONDITION_FAILED', message: 'This role changed since you read it. Read it again and retry.', httpStatus: 412 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
    return true;
  }

  router.get('/roles/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const { db } = getDatabase(getDbPath());
    const data = await roleDto(db, id);
    if (!data) {
      res.status(404).json({
        success: false,
        error: { code: 'ROLE_NOT_FOUND', message: `Role '${id}' not found.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (answerNotModified(req, res, data)) return;
    res.status(200).json({
      success: true,
      data,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users/roles/import { roles, dryRun?, overwrite? }
   * Imports roles in the shape the roles export writes, so a role setup can
   * move between sites. The whole file is checked before anything is
   * written: a bad file changes nothing. Built-in roles are always skipped
   * (a file can never rewrite them), existing custom roles are skipped
   * unless overwrite is true, and dryRun reports the plan without writing.
   * Permissions in skipped roles are not checked, so an export from a site
   * with more permissions still imports the roles this site can use.
   */
  router.post('/roles/import', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = ImportRolesSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid roles file.'));
      return;
    }
    const { dryRun, overwrite } = parsed.data;
    const items = parsed.data.roles.map((role) => ({
      ...role,
      id: role.id ?? slugifyRoleId(role.name),
      permissions: Array.from(new Set(role.permissions)).sort(),
    }));
    if (items.some((role) => role.id.length < 2 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(role.id))) {
      sendError(res, 400, 'VALIDATION_ERROR', 'A role name does not make a usable role ID. Give that role an id in the file.');
      return;
    }
    if (new Set(items.map((r) => r.id)).size !== items.length) {
      sendError(res, 400, 'VALIDATION_ERROR', 'The file lists the same role ID twice.');
      return;
    }
    if (new Set(items.map((r) => r.name.toLowerCase())).size !== items.length) {
      sendError(res, 400, 'VALIDATION_ERROR', 'The file lists the same role name twice.');
      return;
    }

    const { db } = getDatabase(getDbPath());
    const [allRoles, allRolePerms, allPermissions] = await Promise.all([
      execAll(db.select().from(roles)),
      execAll(db.select().from(rolePermissions)),
      execAll(db.select({ id: permissions.id }).from(permissions)),
    ]);
    const existingById = new Map(allRoles.map((r) => [r.id, r]));
    const permsByRole = new Map<string, string[]>();
    for (const rp of allRolePerms) {
      const list = permsByRole.get(rp.roleId) ?? [];
      list.push(rp.permissionId);
      permsByRole.set(rp.roleId, list);
    }
    const validPermSet = new Set(allPermissions.map((p) => p.id));

    const created: string[] = [];
    const updated: string[] = [];
    const skipped: Array<{ id: string; reason: 'built-in' | 'exists' }> = [];
    const writes: typeof items = [];
    for (const item of items) {
      const existing = existingById.get(item.id);
      if (BUILT_IN_ROLE_IDS.has(item.id) || existing?.isSystem) {
        skipped.push({ id: item.id, reason: 'built-in' });
      } else if (existing && !overwrite) {
        skipped.push({ id: item.id, reason: 'exists' });
      } else {
        writes.push(item);
        (existing ? updated : created).push(item.id);
      }
    }

    const unknown = Array.from(new Set(writes.flatMap((r) => r.permissions))).filter((p) => !validPermSet.has(p));
    if (unknown.length > 0) {
      sendError(res, 400, 'INVALID_PERMISSIONS', `Unknown permissions: ${unknown.join(', ')}`);
      return;
    }
    const nameTaken = writes.find((item) =>
      allRoles.some((r) => r.id !== item.id && r.name.toLowerCase() === item.name.toLowerCase())
    );
    if (nameTaken) {
      sendError(res, 409, 'ROLE_NAME_EXISTS', `A different role already uses the name '${nameTaken.name}'.`);
      return;
    }
    for (const item of writes) {
      if (existingById.has(item.id)) {
        const editCheck = await canEditRole(db, req.userSession!.user, item.id);
        if (!editCheck.ok) {
          sendError(res, editCheck.status ?? 403, editCheck.code ?? 'PRIVILEGE_ESCALATION', editCheck.message ?? 'Cannot change this role.');
          return;
        }
      }
    }
    const addedPerms = writes.flatMap((item) => {
      const current = new Set(permsByRole.get(item.id) ?? []);
      return item.permissions.filter((p) => !current.has(p));
    });
    const addedCheck = checkAddedPermissions(req.userSession!.user, Array.from(new Set(addedPerms)));
    if (!addedCheck.ok) {
      sendError(res, addedCheck.status ?? 403, addedCheck.code ?? 'PRIVILEGE_ESCALATION', addedCheck.message ?? 'Privilege escalation denied.');
      return;
    }

    if (!dryRun && writes.length > 0) {
      await execTransaction(db, async (tx) => {
        for (const item of writes) {
          if (existingById.has(item.id)) {
            await execRun(tx.update(roles).set({ name: item.name, description: item.description }).where(eq(roles.id, item.id)));
            await execRun(tx.delete(rolePermissions).where(eq(rolePermissions.roleId, item.id)));
          } else {
            await execRun(tx.insert(roles).values({ id: item.id, name: item.name, description: item.description, isSystem: false }));
          }
          for (const permissionId of item.permissions) {
            await execRun(tx.insert(rolePermissions).values({ roleId: item.id, permissionId }));
          }
        }
      });
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'role.imported',
        targetType: 'role',
        targetId: 'roles',
        details: { created, updated, skipped: skipped.map((s) => s.id), overwrite },
      });
    }
    sendOk(res, { dryRun, overwrite, created, updated, skipped }, dryRun || created.length === 0 ? 200 : 201);
  });

  /**
   * POST /api/v1/users/roles
   * Creates a custom role with validated permissions.
   */
  router.post('/roles', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = CreateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid role payload.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const roleId = parsed.data.id ?? slugifyRoleId(parsed.data.name);
    if (!roleId || roleId.length < 2 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(roleId)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'The role ID needs at least 2 characters: lowercase letters, numbers and hyphens. Use a longer name.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    if (BUILT_IN_ROLE_IDS.has(roleId) || (await execGet(db.select().from(roles).where(eq(roles.id, roleId))))) {
      res.status(409).json({
        success: false,
        error: { code: 'ROLE_EXISTS', message: `Role '${roleId}' already exists.`, httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (await roleNameClash(db, parsed.data.name)) {
      sendError(res, 409, 'ROLE_NAME_EXISTS', `Another role is already named '${parsed.data.name}'.`);
      return;
    }

    const uniquePerms = Array.from(new Set(parsed.data.permissions));
    const seededPerms = await execAll(db.select({ id: permissions.id }).from(permissions));
    const validPermSet = new Set(seededPerms.map((p) => p.id));
    const unknown = uniquePerms.filter((p) => !validPermSet.has(p));
    if (unknown.length > 0) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_PERMISSIONS',
          message: `Unknown permissions: ${unknown.join(', ')}`,
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const addedCheck = checkAddedPermissions(req.userSession!.user, uniquePerms);
    if (!addedCheck.ok) {
      res.status(addedCheck.status ?? 403).json({
        success: false,
        error: {
          code: addedCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: addedCheck.message ?? 'Privilege escalation denied.',
          httpStatus: addedCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    await execTransaction(db, async (tx) => {
      await execRun(
        tx.insert(roles).values({
          id: roleId,
          name: parsed.data.name,
          description: parsed.data.description,
          isSystem: false,
        })
      );
      for (const permissionId of uniquePerms) {
        await execRun(tx.insert(rolePermissions).values({ roleId, permissionId }));
      }
    });

    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.created', targetType: 'role', targetId: roleId, details: { permissions: uniquePerms } });
    res.status(201).json({
      success: true,
      data: {
        id: roleId,
        name: parsed.data.name,
        description: parsed.data.description,
        isSystem: false,
        permissions: uniquePerms,
        userCount: 0,
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

/**
   * POST /api/v1/users/roles/:id/clone { name?, id?, description? }
   * Copies a role's permissions into a new custom role. The super-admin role
   * cannot be cloned, and nobody can clone permissions they do not hold.
   */
  router.post('/roles/:id/clone', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const sourceId = String(req.params.id ?? '');
    const parsed = z
      .object({
        name: z.string().trim().min(1).max(60).optional(),
        id: z.string().trim().min(2).max(40).regex(/^[a-z0-9-]+$/).optional(),
        description: z.string().trim().max(200).optional(),
      })
      .safeParse(req.body ?? {});
    const fail = (status: number, code: string, message: string) =>
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    if (!parsed.success) return fail(400, 'VALIDATION_ERROR', 'Invalid role copy.');
    if (sourceId === 'super-admin') return fail(403, 'SYSTEM_ROLE_LOCKED', 'The super-admin role cannot be copied.');
    const { db } = getDatabase(getDbPath());
    const source = await execGet(db.select().from(roles).where(eq(roles.id, sourceId)));
    if (!source) return fail(404, 'ROLE_NOT_FOUND', `Role '${sourceId}' not found.`);
    const editCheck = await canEditRole(db, req.userSession!.user, sourceId);
    if (!editCheck.ok) return fail(editCheck.status ?? 403, editCheck.code ?? 'PRIVILEGE_ESCALATION', editCheck.message ?? 'Cannot copy this role.');
    const perms = (await execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, sourceId)))).map((r) => r.permissionId);
    const addedCheck = checkAddedPermissions(req.userSession!.user, perms);
    if (!addedCheck.ok) return fail(addedCheck.status ?? 403, addedCheck.code ?? 'PRIVILEGE_ESCALATION', addedCheck.message ?? 'Cannot copy this role.');

    const name = parsed.data.name ?? `${source.name} copy`.slice(0, 60);
    let roleId = parsed.data.id ?? slugifyRoleId(name);
    if (!roleId || roleId.length < 2) roleId = `${sourceId}-copy`.slice(0, 40);
    const taken = async (id: string) => BUILT_IN_ROLE_IDS.has(id) || Boolean(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, id))));
    if (parsed.data.id) {
      if (await taken(roleId)) return fail(409, 'ROLE_EXISTS', `Role '${roleId}' already exists.`);
    } else {
      const base = roleId;
      for (let n = 2; await taken(roleId); n++) roleId = `${base.slice(0, 36)}-${n}`;
    }
    const description = parsed.data.description ?? source.description ?? '';
    await execTransaction(db, async (tx) => {
      await execRun(tx.insert(roles).values({ id: roleId, name, description, isSystem: false }));
      for (const permissionId of perms) await execRun(tx.insert(rolePermissions).values({ roleId, permissionId }));
    });
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.cloned', targetType: 'role', targetId: roleId, details: { from: sourceId, permissions: perms } });
    res.status(201).json({
      success: true,
      data: { id: roleId, name, description, isSystem: false, permissions: perms, userCount: 0 },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PATCH /api/v1/users/roles/:id
   * Updates a role's name, description, and/or permissions (super-admin cannot be edited).
   */
  router.patch('/roles/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (id === 'super-admin') {
      res.status(403).json({
        success: false,
        error: { code: 'SYSTEM_ROLE_LOCKED', message: 'The super-admin role cannot be edited.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const parsed = UpdateRoleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid role update payload.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (parsed.data.name === undefined && parsed.data.description === undefined && parsed.data.permissions === undefined) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Nothing to change: send a name, description or permissions.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select().from(roles).where(eq(roles.id, id)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'ROLE_NOT_FOUND', message: `Role '${id}' not found.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const editCheck = await canEditRole(db, req.userSession!.user, id);
    if (!editCheck.ok) {
      res.status(editCheck.status ?? 403).json({
        success: false,
        error: { code: editCheck.code ?? 'PRIVILEGE_ESCALATION', message: editCheck.message ?? 'Cannot change this role.', httpStatus: editCheck.status ?? 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (await roleIfMatchStale(req, res, db, id)) return;

    if (parsed.data.name !== undefined && (await roleNameClash(db, parsed.data.name, id))) {
      sendError(res, 409, 'ROLE_NAME_EXISTS', `Another role is already named '${parsed.data.name}'.`);
      return;
    }

    let uniquePerms: string[] | undefined;
    if (parsed.data.permissions !== undefined) {
      uniquePerms = Array.from(new Set(parsed.data.permissions));
      const seededPerms = await execAll(db.select({ id: permissions.id }).from(permissions));
      const validPermSet = new Set(seededPerms.map((p) => p.id));
      const unknown = uniquePerms.filter((p) => !validPermSet.has(p));
      if (unknown.length > 0) {
        res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_PERMISSIONS',
            message: `Unknown permissions: ${unknown.join(', ')}`,
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }

      const currentPerms = await execAll(
        db
          .select({ permissionId: rolePermissions.permissionId })
          .from(rolePermissions)
          .where(eq(rolePermissions.roleId, id))
      );
      const currentPermSet = new Set(currentPerms.map((p) => p.permissionId));
      const addedPerms = uniquePerms.filter((p) => !currentPermSet.has(p));
      const addedCheck = checkAddedPermissions(req.userSession!.user, addedPerms);
      if (!addedCheck.ok) {
        res.status(addedCheck.status ?? 403).json({
          success: false,
          error: {
            code: addedCheck.code ?? 'PRIVILEGE_ESCALATION',
            message: addedCheck.message ?? 'Privilege escalation denied.',
            httpStatus: addedCheck.status ?? 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    await execTransaction(db, async (tx) => {
      if (parsed.data.name !== undefined || parsed.data.description !== undefined) {
        await execRun(
          tx
            .update(roles)
            .set({
              ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
              ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
            })
            .where(eq(roles.id, id))
        );
      }
      if (uniquePerms !== undefined) {
        await execRun(tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id)));
        for (const permissionId of uniquePerms) {
          await execRun(tx.insert(rolePermissions).values({ roleId: id, permissionId }));
        }
      }
    });

    const updatedRole = await execGet(db.select().from(roles).where(eq(roles.id, id)));
    const updatedPerms = await execAll(
      db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, id))
    );
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.updated', targetType: 'role', targetId: id, details: { permissions: updatedPerms.map((p) => p.permissionId).sort() } });

    res.status(200).json({
      success: true,
      data: {
        ...updatedRole,
        permissions: updatedPerms.map((p) => p.permissionId),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users/roles/:id/permissions { add?, remove? }
   * Adds and/or removes permissions without replacing the whole set, so two
   * administrators editing different permissions do not overwrite each other.
   * Adding one the role already holds (or removing one it does not) is a
   * no-op for that entry; the answer says what actually changed.
   */
  router.post('/roles/:id/permissions', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const fail = (status: number, code: string, message: string) =>
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    const parsed = z.object({
      add: z.array(z.string().trim().min(1).max(100)).max(200).optional().default([]),
      remove: z.array(z.string().trim().min(1).max(100)).max(200).optional().default([]),
    }).strict().safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_ERROR', 'Give add and/or remove lists of permission names.');
    const add = [...new Set(parsed.data.add)];
    const remove = [...new Set(parsed.data.remove)];
    if (add.length === 0 && remove.length === 0) return fail(400, 'VALIDATION_ERROR', 'Give at least one permission to add or remove.');
    if (add.some((perm) => remove.includes(perm))) return fail(400, 'VALIDATION_ERROR', 'A permission cannot be added and removed in the same request.');
    if (id === 'super-admin') return fail(403, 'SYSTEM_ROLE_LOCKED', 'The super-admin role cannot be edited.');

    const { db } = getDatabase(getDbPath());
    if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, id))))) {
      return fail(404, 'ROLE_NOT_FOUND', `Role '${id}' not found.`);
    }
    const editCheck = await canEditRole(db, req.userSession!.user, id);
    if (!editCheck.ok) return fail(editCheck.status ?? 403, editCheck.code ?? 'PRIVILEGE_ESCALATION', editCheck.message ?? 'Cannot change this role.');

    if (await roleIfMatchStale(req, res, db, id)) return;

    const seededPerms = await execAll(db.select({ id: permissions.id }).from(permissions));
    const validPermSet = new Set(seededPerms.map((perm) => perm.id));
    const unknown = [...add, ...remove].filter((perm) => !validPermSet.has(perm));
    if (unknown.length > 0) return fail(400, 'INVALID_PERMISSIONS', `Unknown permissions: ${[...new Set(unknown)].join(', ')}`);

    const current = new Set(
      (await execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, id))))
        .map((row) => row.permissionId),
    );
    const added = add.filter((perm) => !current.has(perm)).sort();
    const removed = remove.filter((perm) => current.has(perm)).sort();
    const addedCheck = checkAddedPermissions(req.userSession!.user, added);
    if (!addedCheck.ok) return fail(addedCheck.status ?? 403, addedCheck.code ?? 'PRIVILEGE_ESCALATION', addedCheck.message ?? 'Privilege escalation denied.');

    await execTransaction(db, async (tx) => {
      for (const permissionId of added) await execRun(tx.insert(rolePermissions).values({ roleId: id, permissionId }));
      for (const permissionId of removed) {
        await execRun(tx.delete(rolePermissions).where(and(eq(rolePermissions.roleId, id), eq(rolePermissions.permissionId, permissionId))));
      }
    });
    const next = [...current].filter((perm) => !removed.includes(perm)).concat(added).sort();
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.updated', targetType: 'role', targetId: id, details: { added, removed, permissions: next } });
    res.status(200).json({
      success: true,
      data: { id, permissions: next, added, removed },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/users/roles/:id
   * Deletes a custom role if not built-in and not assigned to any user.
   */
  router.delete('/roles/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select().from(roles).where(eq(roles.id, id)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'ROLE_NOT_FOUND', message: `Role '${id}' not found.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (existing.isSystem || BUILT_IN_ROLE_IDS.has(id)) {
      res.status(403).json({
        success: false,
        error: { code: 'SYSTEM_ROLE_LOCKED', message: 'Built-in roles cannot be deleted.', httpStatus: 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const editCheck = await canEditRole(db, req.userSession!.user, id);
    if (!editCheck.ok) {
      res.status(editCheck.status ?? 403).json({
        success: false,
        error: { code: editCheck.code ?? 'PRIVILEGE_ESCALATION', message: editCheck.message ?? 'Cannot change this role.', httpStatus: editCheck.status ?? 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const assigned = await execAll(db.select({ id: users.id }).from(users).where(eq(users.roleId, id)));
    const reassignTo = typeof req.query.reassignTo === 'string' ? req.query.reassignTo.trim() : '';
    if (assigned.length > 0 && !reassignTo) {
      res.status(409).json({
        success: false,
        error: {
          code: 'ROLE_IN_USE',
          message: 'This role is assigned to one or more users. Choose a role to move them to (reassignTo), then delete it.',
          details: { userCount: assigned.length },
          httpStatus: 409,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (reassignTo) {
      if (reassignTo === id || !(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, reassignTo))))) {
        res.status(400).json({
          success: false,
          error: { code: 'REASSIGN_ROLE_INVALID', message: 'Choose a different existing role to move these users to.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const assignCheck = await canAssignRole(db, req.userSession!.user, reassignTo);
      if (!assignCheck.ok) {
        res.status(assignCheck.status ?? 403).json({
          success: false,
          error: { code: assignCheck.code ?? 'PRIVILEGE_ESCALATION', message: assignCheck.message ?? 'Cannot assign this role.', httpStatus: assignCheck.status ?? 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    await execTransaction(db, async (tx) => {
      if (assigned.length > 0) {
        await execRun(tx.update(users).set({ roleId: reassignTo, updatedAt: new Date().toISOString() }).where(eq(users.roleId, id)));
      }
      await execRun(tx.delete(roles).where(eq(roles.id, id)));
    });
    if (assigned.length > 0) {
      for (const u of assigned) fireHook('set_user_role', { userId: u.id, oldRole: id, newRole: reassignTo });
    }
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.deleted', targetType: 'role', targetId: id, details: { reassignedUsers: assigned.length, ...(reassignTo ? { reassignTo } : {}) } });
    res.status(200).json({
      success: true,
      data: { deleted: true, id, reassignedUsers: assigned.length },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  // ---- Account integrity and status previews (read-only helpers) ----
  const sendUsersError2 = (res: Response, status: number, code: string, message: string, details?: unknown) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(status).json({
      success: false,
      error: { code, message, ...(details === undefined ? {} : { details }), httpStatus: status },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  };
  const sendUsersOk = (res: Response, data: unknown) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  };
  const noQuery2 = (req: Request, res: Response, what = 'This list'): boolean => {
    if (Object.keys(req.query).length === 0) return true;
    sendUsersError2(res, 400, 'VALIDATION_ERROR', `${what} takes no query options.`);
    return false;
  };
  type StatusValue = 'active' | 'suspended' | 'pending';
  const previewStatus = async (
    db: ReturnType<typeof getDatabase>['db'],
    caller: { id: string; roleId: string; permissions: string[] },
    target: { id: string; username: string; email: string; displayName: string; roleId: string; status: string },
    to: StatusValue,
  ) => {
    const blockers: string[] = [];
    const warnings: string[] = [];
    const targetCheck = await canModifyTargetUser(db, caller, target.roleId);
    if (!targetCheck.ok) blockers.push(targetCheck.code ?? 'PRIVILEGE_ESCALATION');
    if (
      target.roleId === 'super-admin' && target.status === 'active' && to !== 'active'
    ) {
      const other = await execGet(
        db.select({ id: users.id }).from(users)
          .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'), ne(users.id, target.id))),
      );
      if (!other) blockers.push('LAST_SUPER_ADMIN');
    }
    if (caller.id === target.id && to !== 'active') warnings.push('SELF_LOCKOUT');
    const { sessions } = schemaFor(db);
    const rows = await execAll(db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.userId, target.id)));
    const now = Date.now();
    const activeSessions = rows.filter((r) => Date.parse(String(r.expiresAt)) > now).length;
    return {
      user: { id: target.id, username: target.username, email: target.email, displayName: target.displayName, roleId: target.roleId, status: target.status },
      from: target.status,
      to,
      sameStatus: target.status === to,
      allowed: blockers.length === 0,
      blockers,
      warnings,
      activeSessions,
    };
  };

  /**
   * GET /api/v1/users/integrity
   * Read-only check for broken account/role links (imported or hand-edited
   * rows): accounts pointing at a missing role, and role-permission links
   * pointing at a missing role or permission. Repairs stay deliberate.
   */
  router.get('/integrity', requirePermission('users:manage'), async (req: Request, res: Response) => {
    if (!noQuery(req, res, 'This list')) return;
    const { db } = getDatabase(getDbPath());
    const [allUsers, allRoles, allPermissions, links] = await Promise.all([
      execAll(db.select({ id: users.id, username: users.username, email: users.email, roleId: users.roleId, status: users.status }).from(users)),
      execAll(db.select({ id: roles.id }).from(roles)),
      execAll(db.select({ id: permissions.id }).from(permissions)),
      execAll(db.select().from(rolePermissions)),
    ]);
    const roleIds = new Set(allRoles.map((r) => r.id));
    const permissionIds = new Set(allPermissions.map((p) => p.id));
    const missingRoleUsers = allUsers.filter((u) => !roleIds.has(u.roleId));
    const unknownRoleLinks = links.filter((l) => !roleIds.has(l.roleId));
    const unknownPermissionLinks = links.filter((l) => !permissionIds.has(l.permissionId));
    const problemCount = missingRoleUsers.length + unknownRoleLinks.length + unknownPermissionLinks.length;
    sendUsersOk(res, {
      healthy: problemCount === 0,
      problemCount,
      counts: {
        users: allUsers.length,
        roles: allRoles.length,
        permissions: allPermissions.length,
        rolePermissionLinks: links.length,
      },
      missingRoleUsers,
      unknownRoleLinks,
      unknownPermissionLinks,
    });
  });

  /**
   * GET /api/v1/users/stale-pending?days=7
   * Pending accounts older than the given age (default 7 days, 0-365),
   * oldest first, with the state of their latest unused set-password
   * token (live / expired / none) so invites can be resent or cancelled.
   * Token values and hashes are never returned.
   */
  router.get('/stale-pending', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const keys = Object.keys(req.query);
    const rawDays = typeof req.query.days === 'string' ? req.query.days : undefined;
    const days = rawDays === undefined ? 7 : Number(rawDays);
    if (keys.some((k) => k !== 'days') || !Number.isInteger(days) || days < 0 || days > 365) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give days as a whole number from 0 to 365.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const cutoff = Date.now() - days * 86400000;
    const pending = await execAll(
      db.select({
        id: users.id, username: users.username, email: users.email, displayName: users.displayName,
        roleId: users.roleId, status: users.status, createdAt: users.createdAt,
      }).from(users).where(eq(users.status, 'pending')).orderBy(asc(users.createdAt), asc(users.id)),
    );
    const stale = pending.filter((u) => {
      const created = Date.parse(String(u.createdAt));
      return Number.isFinite(created) && created <= cutoff;
    });
    const { passwordResetTokens } = schemaFor(db);
    const tokens = stale.length
      ? await execAll(db.select({
          userId: passwordResetTokens.userId, expiresAt: passwordResetTokens.expiresAt,
          usedAt: passwordResetTokens.usedAt, createdAt: passwordResetTokens.createdAt,
        }).from(passwordResetTokens))
      : [];
    const latestByUser = new Map<string, { expiresAt: string; createdAt: string }>();
    for (const token of tokens) {
      if (token.usedAt) continue;
      const prev = latestByUser.get(String(token.userId));
      if (!prev || String(token.createdAt) > prev.createdAt) {
        latestByUser.set(String(token.userId), { expiresAt: String(token.expiresAt), createdAt: String(token.createdAt) });
      }
    }
    const now = Date.now();
    const items = stale.map((u) => {
      const token = latestByUser.get(u.id);
      return {
        ...u,
        ageDays: Math.floor((now - Date.parse(String(u.createdAt))) / 86400000),
        inviteState: !token ? 'none' : Date.parse(token.expiresAt) > now ? 'live' : 'expired',
        inviteExpiresAt: token?.expiresAt ?? null,
      };
    });
    sendUsersOk(res, { days, items, total: items.length, pendingTotal: pending.length });
  });

  /**
   * POST /api/v1/users/status-preview/bulk { ids, status }
   * Per-account preview of a bulk status change (1-50 ids): allowed,
   * blockers and warnings for each, duplicates and unknown ids flagged.
   * Applies nothing; each account is judged on its own, so suspending
   * several super-admins at once still needs care at apply time.
   */
  router.post('/status-preview/bulk', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({
      ids: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
      status: z.enum(['active', 'suspended', 'pending']),
    }).strict().safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give 1 to 50 account ids and a status of active, suspended or pending.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const seen = new Set<string>();
    const items = [];
    for (const id of parsed.data.ids) {
      if (seen.has(id)) {
        items.push({ id, allowed: false, blockers: ['DUPLICATE_IN_BATCH'], warnings: [] as string[] });
        continue;
      }
      seen.add(id);
      const target = await execGet(db.select().from(users).where(eq(users.id, id)));
      if (!target) {
        items.push({ id, allowed: false, blockers: ['USER_NOT_FOUND'], warnings: [] as string[] });
        continue;
      }
      const preview = await previewStatus(db, req.userSession!.user, target, parsed.data.status);
      items.push({ id, ...preview });
    }
    const allowedCount = items.filter((i) => i.allowed).length;
    sendUsersOk(res, {
      status: parsed.data.status,
      items,
      total: items.length,
      allowedCount,
      blockedCount: items.length - allowedCount,
    });
  });

  /**
   * POST /api/v1/users/:id/status-preview { status }
   * What changing this account's status would involve: same-status,
   * blockers (target-rank rule, last active super-admin), warnings
   * (locking yourself out) and live session count. Applies nothing.
   */
  router.post('/:id/status-preview', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ status: z.enum(['active', 'suspended', 'pending']) }).strict().safeParse(req.body);
    if (!parsed.success) {
      sendUsersError(res, 400, 'VALIDATION_ERROR', 'Give a status of active, suspended or pending.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const target = await execGet(db.select().from(users).where(eq(users.id, String(req.params.id))));
    if (!target) {
      sendUsersError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    sendUsersOk(res, await previewStatus(db, req.userSession!.user, target, parsed.data.status));
  });

  /**
   * POST /api/v1/users/roles/:id/permission-preview { permissions }
   * What saving these permissions would change, without saving: added,
   * removed, unchanged and how many accounts hold the role. Lets the
   * Roles screen warn before a change takes effect. Read-only, no audit.
   */
  router.post('/roles/:id/permission-preview', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const fail = (status: number, code: string, message: string) =>
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    if (id === 'super-admin') return fail(403, 'SYSTEM_ROLE_LOCKED', 'The super-admin role always has every permission; there is nothing to preview.');
    const parsed = z.object({ permissions: z.array(z.string().trim().min(1).max(100)).max(500) }).safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_ERROR', 'Give the permission list to preview.');
    const { db } = getDatabase(getDbPath());
    if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, id))))) {
      return fail(404, 'ROLE_NOT_FOUND', `Role '${id}' not found.`);
    }
    const wanted = Array.from(new Set(parsed.data.permissions));
    const seeded = new Set((await execAll(db.select({ id: permissions.id }).from(permissions))).map((row) => row.id));
    const unknown = wanted.filter((perm) => !seeded.has(perm));
    if (unknown.length > 0) return fail(400, 'INVALID_PERMISSIONS', `Unknown permissions: ${unknown.join(', ')}`);
    const current = (await execAll(
      db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, id))
    )).map((row) => row.permissionId);
    const currentSet = new Set(current);
    const wantedSet = new Set(wanted);
    const [affected] = await execAll(db.select({ total: count() }).from(users).where(eq(users.roleId, id)));
    res.status(200).json({
      success: true,
      data: {
        roleId: id,
        added: wanted.filter((perm) => !currentSet.has(perm)).sort(),
        removed: current.filter((perm) => !wantedSet.has(perm)).sort(),
        unchanged: wanted.filter((perm) => currentSet.has(perm)).sort(),
        affectedUsers: Number(affected?.total ?? 0),
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/stats
   * Counts only: total, by status, by role, and two-factor coverage of
   * active accounts. No names or addresses, so it is safe for a summary
   * strip. Defined before any /users/:id read so it is never shadowed.
   */
  router.get('/stats', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const { userTotp } = schemaFor(db);
    const [byStatusRows, byRoleRows, totpRows] = await Promise.all([
      execAll(db.select({ status: users.status, total: count() }).from(users).groupBy(users.status)),
      execAll(db.select({ roleId: users.roleId, total: count() }).from(users).groupBy(users.roleId)),
      execAll(
        db
          .select({ total: count() })
          .from(userTotp)
          .innerJoin(users, eq(userTotp.userId, users.id))
          .where(and(eq(userTotp.enabled, true), eq(users.status, 'active')))
      ),
    ]);
    const byStatus: Record<string, number> = { active: 0, suspended: 0, pending: 0 };
    for (const row of byStatusRows) byStatus[row.status] = Number(row.total);
    const byRole: Record<string, number> = {};
    for (const row of byRoleRows) byRole[row.roleId] = Number(row.total);
    res.status(200).json({
      success: true,
      data: {
        total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
        byStatus,
        byRole,
        twoFactor: { enabled: Number(totpRows[0]?.total ?? 0), activeUsers: byStatus.active ?? 0 },
      },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/check?username=&email=
   * Is this username / email free for a new account? Case-insensitive,
   * same rules as creating a user. At least one of the two is required.
   * Answers availability only — never who holds a taken name.
   */
  router.get('/check', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
    const email = typeof req.query.email === 'string' ? req.query.email.trim() : '';
    if (!username && !email) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give a username, an email address, or both.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const data: Record<string, { value: string; available: boolean; reason?: string }> = {};
    if (username) {
      if (!/^[a-zA-Z0-9_-]{3,30}$/.test(username)) {
        data.username = { value: username.slice(0, 100), available: false, reason: 'invalid' };
      } else {
        const taken = await execGet(
          db.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
        );
        data.username = { value: username, available: !taken, ...(taken ? { reason: 'taken' } : {}) };
      }
    }
    if (email) {
      if (!z.string().email().safeParse(email).success || email.length > 254) {
        data.email = { value: email.slice(0, 254), available: false, reason: 'invalid' };
      } else {
        const taken = await execGet(
          db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
        );
        data.email = { value: email, available: !taken, ...(taken ? { reason: 'taken' } : {}) };
      }
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/users/dormant?days=90&page=&perPage=
   * Active accounts older than `days` with no sign-in in that time
   * (never signed in counts), oldest account first. Sign-ins come from
   * the audit log, so an account from before audit sign-ins were kept
   * can look dormant — the answer says so via lastLoginAt: null.
   */
  router.get('/dormant', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const daysRaw = req.query.days === undefined ? '90' : String(req.query.days);
    const days = Number(daysRaw);
    if (!Number.isInteger(days) || days < 7 || days > 3650) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'days must be a whole number from 7 to 3650.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const { db } = getDatabase(getDbPath());
    const { auditLog } = schemaFor(db);
    const [active, logins] = await Promise.all([
      execAll(
        db
          .select({ id: users.id, username: users.username, email: users.email, displayName: users.displayName, roleId: users.roleId, createdAt: users.createdAt })
          .from(users)
          .where(eq(users.status, 'active'))
          .orderBy(asc(users.createdAt), asc(users.id))
      ),
      execAll(
        db
          .select({ actorId: auditLog.actorId, lastAt: sql<string>`max(${auditLog.at})` })
          .from(auditLog)
          .where(eq(auditLog.action, 'auth.login'))
          .groupBy(auditLog.actorId)
      ),
    ]);
    const lastLogin = new Map(logins.filter((row) => row.actorId).map((row) => [row.actorId as string, row.lastAt]));
    const dormant = active
      .filter((user) => {
        const created = Date.parse(user.createdAt);
        if (!Number.isFinite(created) || created > Date.parse(cutoff)) return false;
        const last = lastLogin.get(user.id);
        return !last || Date.parse(last) <= Date.parse(cutoff);
      })
      .map((user) => ({ ...user, lastLoginAt: lastLogin.get(user.id) ?? null }));
    res.status(200).json({
      success: true,
      data: { items: dormant.slice((page - 1) * perPage, page * perPage), total: dormant.length, page, perPage, days, cutoff },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/availability?username=&email=&excludeUserId=
   * Whether a username/email is free (any letter case), for the create/edit
   * forms. Admin only: sign-up answers stay the same taken or free. Keep
   * ahead of any GET /users/:id single read, or it is shadowed.
   */
  router.get('/availability', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : undefined;
    const email = typeof req.query.email === 'string' ? req.query.email.trim() : undefined;
    const excludeUserId = typeof req.query.excludeUserId === 'string' ? req.query.excludeUserId.trim() : undefined;
    const bad = (message: string) =>
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message, httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    if (!username && !email) return bad('Give a username, an email address, or both.');
    if (username !== undefined && !/^[a-zA-Z0-9_-]{3,30}$/.test(username)) return bad('Username may only contain letters, numbers, _ and -, 3-30 characters.');
    if (email !== undefined && !z.string().max(254).email().safeParse(email).success) return bad('Enter a valid email address.');
    const { db } = getDatabase(getDbPath());
    if (excludeUserId) {
      const excluded = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, excludeUserId)));
      if (!excluded) {
        return res.status(404).json({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      }
    }
    const taken = async (column: typeof users.username | typeof users.email, value: string) => {
      const row = await execGet(
        db.select({ id: users.id }).from(users).where(sql`lower(${column}) = ${value.toLowerCase()}`)
      );
      return Boolean(row && row.id !== excludeUserId);
    };
    const data: Record<string, { value: string; available: boolean }> = {};
    if (username !== undefined) data.username = { value: username, available: !(await taken(users.username, username)) };
    if (email !== undefined) data.email = { value: email.toLowerCase(), available: !(await taken(users.email, email)) };
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/users?page=&perPage=&search=
   * Lists users (excluding password hashes), oldest first, 50 a page (at most 200).
   * An unknown roleId is refused (400), never silently treated as "all roles".
   */

  const sendJson = (res: Response, status: number, data: unknown) =>
    res.status(status).json({ success: status < 400, ...(status < 400 ? { data } : { error: data }), meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  const sendError = (res: Response, status: number, code: string, message: string) =>
    sendJson(res, status, { code, message, httpStatus: status });
  /** One account by id with the target-rank rule; answers 404/403 and returns null when refused. */
  const targetUser = async (req: Request, res: Response, db: ReturnType<typeof getDatabase>['db']) => {
    const { users: usersTable } = schemaFor(db);
    const target = await execGet(db.select().from(usersTable).where(eq(usersTable.id, String(req.params.id))));
    if (!target) { sendError(res, 404, 'USER_NOT_FOUND', 'User not found.'); return null; }
    const check = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!check.ok) { sendError(res, check.status ?? 403, check.code ?? 'PRIVILEGE_ESCALATION', check.message ?? 'You cannot access this account.'); return null; }
    return target;
  };

  /**
   * GET /api/v1/users/without-two-factor?role=&page=&perPage=
   * Active accounts with no enabled two-factor sign-in, for rolling out a
   * two-factor requirement. Counts and safe fields only. Keep this ahead of
   * any single-user read so "without-two-factor" is never read as a user id.
   */
  router.get('/without-two-factor', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const schema = schemaFor(db);
    const role = typeof req.query.role === 'string' && req.query.role.trim() ? req.query.role.trim() : undefined;
    if (role && !(await execGet(db.select({ id: schema.roles.id }).from(schema.roles).where(eq(schema.roles.id, role))))) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'That role does not exist.');
    }
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
    const where = role
      ? and(eq(schema.users.status, 'active'), eq(schema.users.roleId, role))
      : eq(schema.users.status, 'active');
    const [active, totpRows] = await Promise.all([
      execAll(db.select({ id: schema.users.id, username: schema.users.username, email: schema.users.email, displayName: schema.users.displayName, roleId: schema.users.roleId, status: schema.users.status, createdAt: schema.users.createdAt }).from(schema.users).where(where).orderBy(asc(schema.users.createdAt), asc(schema.users.id))),
      execAll(db.select({ userId: schema.userTotp.userId, enabled: schema.userTotp.enabled }).from(schema.userTotp)),
    ]);
    const enabled = new Set(totpRows.filter((r) => Boolean(r.enabled)).map((r) => r.userId));
    const items = active.filter((u) => !enabled.has(u.id));
    res.setHeader('Cache-Control', 'private, no-store');
    return sendJson(res, 200, { items: items.slice((page - 1) * perPage, page * perPage), total: items.length, page, perPage });
  });

  /**
   * GET /api/v1/users/:id/login-history?limit=1-100&result=all|success|failed
   * One person's recent sign-ins and failed attempts, for sign-in help.
   * Failed attempts are recorded under the typed identifier, so both the
   * email address and the username are looked up and de-duplicated.
   */
  router.get('/:id/login-history', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const result = typeof req.query.result === 'string' ? req.query.result : 'all';
    const limitRaw = req.query.limit === undefined ? 20 : Number(req.query.limit);
    if (!['all', 'success', 'failed'].includes(result) || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Use limit 1-100 and result all, success or failed.');
    }
    const { db } = getDatabase(getDbPath());
    const target = await targetUser(req, res, db);
    if (!target) return;
    const identifiers = [...new Set([target.email, target.username].map((v) => String(v).trim().toLowerCase().slice(0, 120)))];
    const [good, ...badLists] = await Promise.all([
      result === 'failed' ? Promise.resolve([]) : listAudit(db, { actorId: target.id, action: 'auth.login', newest: true, limit: limitRaw }),
      ...(result === 'success' ? [] : identifiers.map((targetId) => listAudit(db, { action: 'auth.login_failed', targetId, newest: true, limit: limitRaw }))),
    ]);
    const seen = new Set<number>();
    const items = [...good.map((e) => ({ e, ok: true })), ...badLists.flat().map((e) => ({ e, ok: false }))]
      .filter(({ e }) => !seen.has(e.seq) && seen.add(e.seq))
      .sort((a, b) => b.e.seq - a.e.seq)
      .slice(0, limitRaw)
      .map(({ e, ok }) => {
        const d = (e.details ?? {}) as { ip?: unknown; device?: unknown; method?: unknown; reason?: unknown };
        return { at: e.at, ok, ip: typeof d.ip === 'string' ? truncateIp(d.ip) : null, device: typeof d.device === 'string' ? d.device : null, method: typeof d.method === 'string' ? d.method : null, reason: ok ? null : (typeof d.reason === 'string' ? d.reason : null) };
      });
    res.setHeader('Cache-Control', 'private, no-store');
    return sendJson(res, 200, { items, userId: target.id });
  });

  /**
   * GET /api/v1/users/:id/credentials
   * What sign-in credentials one person holds, for sign-in help before
   * revoking anything. Names and dates only: never a token, credential id,
   * counter or secret.
   */
  router.get('/:id/credentials', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const schema = schemaFor(db);
    const target = await targetUser(req, res, db);
    if (!target) return;
    const [totp, appPasswords, passkeyRows] = await Promise.all([
      execGet(db.select({ enabled: schema.userTotp.enabled }).from(schema.userTotp).where(eq(schema.userTotp.userId, target.id))),
      execAll(db.select({ id: schema.applicationPasswords.id, name: schema.applicationPasswords.name, expiresAt: schema.applicationPasswords.expiresAt, lastUsedAt: schema.applicationPasswords.lastUsedAt, createdAt: schema.applicationPasswords.createdAt }).from(schema.applicationPasswords).where(eq(schema.applicationPasswords.userId, target.id)).orderBy(desc(schema.applicationPasswords.createdAt))),
      execAll(db.select({ id: schema.passkeys.id, name: schema.passkeys.name, createdAt: schema.passkeys.createdAt }).from(schema.passkeys).where(eq(schema.passkeys.userId, target.id)).orderBy(desc(schema.passkeys.createdAt))),
    ]);
    const now = Date.now();
    res.setHeader('Cache-Control', 'private, no-store');
    return sendJson(res, 200, {
      userId: target.id,
      twoFactorEnabled: Boolean(totp?.enabled),
      applicationPasswords: appPasswords.map((a) => ({ ...a, state: a.expiresAt && !(Date.parse(a.expiresAt) > now) ? 'expired' : 'live' })),
      passkeys: passkeyRows,
    });
  });

  /**
   * POST /api/v1/users/:id/permission-check { permission }
   * Why one person can or cannot do something: through their role, because
   * super-admin passes every check, or not at all. Read-only, no audit entry.
   */
  router.post('/:id/permission-check', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ permission: z.string().trim().min(1).max(120) }).safeParse(req.body);
    if (!parsed.success) return sendError(res, 400, 'VALIDATION_ERROR', 'Give the permission to check.');
    const { db } = getDatabase(getDbPath());
    const schema = schemaFor(db);
    const target = await targetUser(req, res, db);
    if (!target) return;
    const known = await execGet(db.select({ id: schema.permissions.id }).from(schema.permissions).where(eq(schema.permissions.id, parsed.data.permission)));
    if (!known) return sendError(res, 400, 'INVALID_PERMISSION', 'That permission does not exist.');
    let allowed = false;
    let via: 'super-admin' | 'role' | 'none' = 'none';
    if (target.roleId === 'super-admin') { allowed = true; via = 'super-admin'; }
    else {
      const grant = await execGet(db.select({ permissionId: schema.rolePermissions.permissionId }).from(schema.rolePermissions)
        .where(and(eq(schema.rolePermissions.roleId, target.roleId), eq(schema.rolePermissions.permissionId, parsed.data.permission))));
      if (grant) { allowed = true; via = 'role'; }
    }
    res.setHeader('Cache-Control', 'private, no-store');
    return sendJson(res, 200, { userId: target.id, permission: parsed.data.permission, allowed, via, roleId: target.roleId, status: target.status });
  });

  router.get('/', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const rawSort = typeof req.query.sort === 'string' ? req.query.sort : '';
    const rawOrder = typeof req.query.order === 'string' ? req.query.order : '';
    if ((rawSort && !['created', 'name', 'email', 'username', 'role', 'status', 'createdAt', 'displayName', 'updatedAt'].includes(rawSort)) || (rawOrder && !['asc', 'desc'].includes(rawOrder))) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Sort by created, name, email, username, role or status, in asc or desc order.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    let q;
    try {
      const listQuery = { ...(req.query as Record<string, unknown>) };
      const sortAlias: Record<string, string> = { name: 'displayName', created: 'createdAt', role: 'roleId', status: 'status' };
      if (typeof listQuery.sort === 'string' && sortAlias[listQuery.sort]) listQuery.sort = sortAlias[listQuery.sort];
      if (listQuery.limit === undefined && listQuery.perPage !== undefined) listQuery.limit = listQuery.perPage;
      q = parseListQuery(listQuery, {
        sorts: ['createdAt', 'username', 'email', 'displayName', 'updatedAt', 'roleId', 'status'],
        defaultSort: 'createdAt',
        fields: ['id', 'username', 'email', 'displayName', 'avatarUrl', 'roleId', 'status', 'createdAt', 'updatedAt'],
      });
    } catch (err) {
      if (sendListQueryError(res, err)) return;
      throw err;
    }
    const { page, limit: perPage } = q;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase().slice(0, 100) : '';
    const roleId = typeof req.query.roleId === 'string' ? req.query.roleId.trim().slice(0, 64) : '';
    if (roleId && !(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))))) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown role filter.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    if (status !== undefined && !['active', 'suspended', 'pending'].includes(status)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Unknown user status filter. Use active, suspended or pending.', httpStatus: 400 },
      });
      return;
    }
    const role = typeof req.query.role === 'string' ? req.query.role.trim() : '';
    if (role && !/^[a-z0-9-]{1,40}$/.test(role)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Give a role id like editor, or leave the role filter out.', httpStatus: 400 },
      });
      return;
    }
    const sort = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : 'created';
    const order = typeof req.query.order === 'string' && req.query.order ? req.query.order : 'asc';
    const sortColumns = { created: users.createdAt, name: users.displayName, email: users.email, username: users.username, role: users.roleId, status: users.status } as const;
    if (!(sort in sortColumns) || (order !== 'asc' && order !== 'desc')) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Sort by created, name, email, username, role or status, in asc or desc order.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const sortColumn = sortColumns[sort as keyof typeof sortColumns];
    const parseDay = (v: unknown): string | null | undefined => {
      if (v === undefined) return undefined;
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
      const d = new Date(`${v}T00:00:00.000Z`);
      return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d.toISOString();
    };
    const createdAfter = parseDay(req.query.createdAfter);
    const createdBefore = parseDay(req.query.createdBefore);
    if (createdAfter === null || createdBefore === null || (createdAfter && createdBefore && createdAfter >= createdBefore)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'createdAfter/createdBefore must be YYYY-MM-DD dates, after before before.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    // "!" escapes LIKE wildcards the same way on SQLite, PostgreSQL and MySQL.
    const pattern = `%${search.replace(/[!%_]/g, '!$&')}%`;
    const conditions = [
      ...(search
        ? [or(...[users.username, users.email, users.displayName].map((column) => sql`lower(${column}) like ${pattern} escape '!'`))]
        : []),
      ...(role ? [eq(users.roleId, role)] : []),
      ...(roleId ? [eq(users.roleId, roleId)] : []),
      ...(status ? [eq(users.status, status as 'active' | 'pending' | 'suspended')] : []),
      ...(createdAfter ? [gte(users.createdAt, createdAfter)] : []),
      ...(createdBefore ? [lt(users.createdAt, createdBefore)] : []),
    ];
    const filter = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalRow] = await execAll(db.select({ total: count() }).from(users).where(filter));
    const items = await execAll(db
      .select({
        id: users.id,
        username: users.username,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        roleId: users.roleId,
        status: users.status,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(filter)
      .orderBy(order === 'desc' ? desc(sql`lower(${sortColumn})`) : asc(sql`lower(${sortColumn})`), asc(users.id))
      .limit(perPage)
      .offset((page - 1) * perPage));

    // Sign-in health at a glance for this page only: counts, never secrets.
    const ids = items.map((i) => i.id);
    const { sessions, applicationPasswords, passkeys, userTotp } = schemaFor(db);
    const nowIso = new Date().toISOString();
    const [sessionRows, appRows, passkeyRows, totpRows] = ids.length ? await Promise.all([
      execAll(db.select({ userId: sessions.userId, expiresAt: sessions.expiresAt }).from(sessions).where(inArray(sessions.userId, ids))),
      execAll(db.select({ userId: applicationPasswords.userId, expiresAt: applicationPasswords.expiresAt }).from(applicationPasswords).where(inArray(applicationPasswords.userId, ids))),
      execAll(db.select({ userId: passkeys.userId }).from(passkeys).where(inArray(passkeys.userId, ids))),
      execAll(db.select({ userId: userTotp.userId, enabled: userTotp.enabled }).from(userTotp).where(inArray(userTotp.userId, ids))),
    ]) : [[], [], [], []];
    const live = (rows: { userId: string; expiresAt: string | null }[]) => {
      const m = new Map<string, number>();
      for (const r of rows) if (!r.expiresAt || r.expiresAt > nowIso) m.set(r.userId, (m.get(r.userId) ?? 0) + 1);
      return m;
    };
    const sessionCounts = live(sessionRows as { userId: string; expiresAt: string | null }[]);
    const appCounts = live(appRows as { userId: string; expiresAt: string | null }[]);
    const passkeyCounts = new Map<string, number>();
    for (const r of passkeyRows) passkeyCounts.set(r.userId, (passkeyCounts.get(r.userId) ?? 0) + 1);
    const totpOn = new Set(totpRows.filter((r) => r.enabled).map((r) => r.userId));
    const pendingIds = items.filter((u) => u.status === 'pending').map((u) => u.id);
    const linkExpiry = new Map<string, string>();
    const signUps = new Set<string>();
    if (pendingIds.length > 0) {
      const { passwordResetTokens } = schemaFor(db);
      const links = await execAll(db.select({ userId: passwordResetTokens.userId, expiresAt: passwordResetTokens.expiresAt, purpose: passwordResetTokens.purpose }).from(passwordResetTokens).where(and(inArray(passwordResetTokens.userId, pendingIds), isNull(passwordResetTokens.usedAt))));
      for (const l of links) if (l.purpose === 'email_verification') signUps.add(l.userId);
      for (const l of links) if (!linkExpiry.has(l.userId) || l.expiresAt > linkExpiry.get(l.userId)!) linkExpiry.set(l.userId, l.expiresAt);
    }
    const paused = await pausedSignIns(items);
    const enriched = items.map((i) => ({ ...i, signInPaused: paused.has(i.id), pendingLinkExpiresAt: i.status === 'pending' ? (linkExpiry.get(i.id) ?? null) : null, selfSignUp: signUps.has(i.id), twoFactorEnabled: totpOn.has(i.id), passkeyCount: passkeyCounts.get(i.id) ?? 0, appPasswordCount: appCounts.get(i.id) ?? 0, sessionCount: sessionCounts.get(i.id) ?? 0 }));
    res.status(200).json({
      success: true,
      data: { items: enriched, total: Number(totalRow?.total ?? 0), page, perPage },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** GET /api/v1/users/roles/:id/users — people holding one role, paged. */
  router.get('/roles/:id/users', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const roleId = String(req.params.id);
    if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))))) {
      res.status(404).json({ success: false, error: { code: 'ROLE_NOT_FOUND', message: 'Role not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
    const [totalRow] = await execAll(db.select({ total: count() }).from(users).where(eq(users.roleId, roleId)));
    const items = await execAll(db.select({ id: users.id, username: users.username, email: users.email, displayName: users.displayName, status: users.status, createdAt: users.createdAt }).from(users).where(eq(users.roleId, roleId)).orderBy(asc(users.createdAt), asc(users.id)).limit(perPage).offset((page - 1) * perPage));
    res.status(200).json({ success: true, data: { items, total: Number(totalRow?.total ?? 0), page, perPage }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/users/bulk-delete { ids, reassignTo? }
   * Deletes many accounts with the single-delete guards per row: never
   * yourself, never the last active super-admin, content owners are
   * skipped unless reassignTo names who takes their posts/media.
   */
  router.post('/bulk-delete', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ ids: z.array(z.string().trim().min(1)).min(1).max(100), reassignTo: z.string().trim().min(1).optional() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give 1 to 100 user ids to delete.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const ids = [...new Set(parsed.data.ids)];
    const { db } = getDatabase(getDbPath());
    const reassignTo = parsed.data.reassignTo;
    if (reassignTo && (ids.includes(reassignTo) || !(await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, reassignTo)))))) {
      res.status(400).json({ success: false, error: { code: 'REASSIGN_USER_INVALID', message: 'Choose an existing person who is not being deleted to take over the content.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { posts, postRevisions, mediaAssets } = schemaFor(db);
    let activeSupers = Number((await execGet(db.select({ n: sql<number>`count(*)` }).from(users).where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active')))))?.n ?? 0);
    const results: { id: string; status: string; code?: string }[] = [];
    for (const userId of ids) {
      if (req.userSession?.user.id === userId) { results.push({ id: userId, status: 'skipped', code: 'CANNOT_DELETE_SELF' }); continue; }
      const existing = await execGet(db.select({ id: users.id, username: users.username, roleId: users.roleId, status: users.status }).from(users).where(eq(users.id, userId)));
      if (!existing) { results.push({ id: userId, status: 'skipped', code: 'USER_NOT_FOUND' }); continue; }
      const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
      if (!targetCheck.ok) { results.push({ id: userId, status: 'skipped', code: targetCheck.code ?? 'PRIVILEGE_ESCALATION' }); continue; }
      if (existing.roleId === 'super-admin' && existing.status === 'active' && activeSupers <= 1) { results.push({ id: userId, status: 'skipped', code: 'LAST_SUPER_ADMIN' }); continue; }
      const ownedCount = async (table: typeof posts | typeof postRevisions | typeof mediaAssets, column: Parameters<typeof eq>[0]) =>
        Number((await execGet(db.select({ n: sql<number>`count(*)` }).from(table).where(eq(column, userId))))?.n ?? 0);
      const owned = (await ownedCount(posts, posts.authorId)) + (await ownedCount(postRevisions, postRevisions.authorId)) + (await ownedCount(mediaAssets, mediaAssets.uploadedBy));
      if (owned > 0 && !reassignTo) { results.push({ id: userId, status: 'skipped', code: 'USER_HAS_CONTENT' }); continue; }
      await execTransaction(db, async (tx) => {
        if (reassignTo) {
          await execRun(tx.update(posts).set({ authorId: reassignTo }).where(eq(posts.authorId, userId)));
          await execRun(tx.update(postRevisions).set({ authorId: reassignTo }).where(eq(postRevisions.authorId, userId)));
          await execRun(tx.update(mediaAssets).set({ uploadedBy: reassignTo }).where(eq(mediaAssets.uploadedBy, userId)));
        }
        await execRun(tx.delete(users).where(eq(users.id, userId)));
      });
      if (existing.roleId === 'super-admin' && existing.status === 'active') activeSupers -= 1;
      await deleteMemberLevels(userId).catch(() => undefined);
      fireHook('delete_user', { userId, roleId: existing.roleId });
      await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.deleted', targetType: 'user', targetId: userId, details: { username: existing.username, roleId: existing.roleId, bulk: true } });
      results.push({ id: userId, status: 'deleted' });
    }
    const deleted = results.filter((r) => r.status === 'deleted').length;
    if (deleted) publicRouteCache.invalidateAll();
    res.status(200).json({ success: true, data: { deleted, results }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** POST /api/v1/users/:id/cancel-invite — kill a pending account's links; the account stays. */
  router.post('/:id/cancel-invite', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const userId = String(req.params.id);
    const existing = await execGet(db.select({ id: users.id, roleId: users.roleId, status: users.status }).from(users).where(eq(users.id, userId)));
    if (!existing) { res.status(404).json({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
    if (!targetCheck.ok) { res.status(targetCheck.status ?? 403).json({ success: false, error: { code: targetCheck.code ?? 'PRIVILEGE_ESCALATION', message: targetCheck.message ?? 'Cannot modify this account.', httpStatus: targetCheck.status ?? 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    if (existing.status !== 'pending') { res.status(409).json({ success: false, error: { code: 'NOT_PENDING', message: 'This account is not waiting for an invitation.', httpStatus: 409 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    const { passwordResetTokens } = schemaFor(db);
    const links = await execAll(db.select({ id: passwordResetTokens.id }).from(passwordResetTokens).where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt))));
    await execRun(db.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt))));
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.invite_cancelled', targetType: 'user', targetId: userId, details: { cancelledLinks: links.length } });
    res.status(200).json({ success: true, data: { cancelledLinks: links.length }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /** POST /api/v1/users/:id/send-password-reset — email an active person a reset link; link never returned. */
  router.post('/:id/send-password-reset', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { db } = getDatabase(getDbPath());
    const userId = String(req.params.id);
    const existing = await execGet(db.select({ id: users.id, email: users.email, roleId: users.roleId, status: users.status }).from(users).where(eq(users.id, userId)));
    if (!existing) { res.status(404).json({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
    if (!targetCheck.ok) { res.status(targetCheck.status ?? 403).json({ success: false, error: { code: targetCheck.code ?? 'PRIVILEGE_ESCALATION', message: targetCheck.message ?? 'Cannot modify this account.', httpStatus: targetCheck.status ?? 403 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    if (existing.status !== 'active') { res.status(409).json({ success: false, error: { code: 'NOT_ACTIVE', message: 'Only an active account can be sent a password-reset link. Resend the invitation instead.', httpStatus: 409 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } }); return; }
    const siteName = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;
    const { emailed } = await requestPasswordReset(db, existing.email, { siteUrl: getEnvConfig().SITE_URL, siteName });
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.password_reset_sent', targetType: 'user', targetId: userId, details: { emailed } });
    res.status(200).json({ success: true, data: { sent: true, emailed }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * GET /api/v1/users/permissions/:id/users?page=&perPage=
   * Who holds one permission, through their role. The super-admin role
   * passes every check, so its people are always included.
   */
  router.get('/permissions/:id/users', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const permissionId = String(req.params.id ?? '');
    const { db } = getDatabase(getDbPath());
    if (!(await execGet(db.select({ id: permissions.id }).from(permissions).where(eq(permissions.id, permissionId))))) {
      res.status(404).json({
        success: false,
        error: { code: 'PERMISSION_NOT_FOUND', message: `Permission '${permissionId}' not found.`, httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const granting = await execAll(
      db.select({ roleId: rolePermissions.roleId }).from(rolePermissions).where(eq(rolePermissions.permissionId, permissionId))
    );
    const roleIds = [...new Set([...granting.map((r) => r.roleId), 'super-admin'])];
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
    const filter = inArray(users.roleId, roleIds);
    const [totalRow] = await execAll(db.select({ total: count() }).from(users).where(filter));
    const items = await execAll(db
      .select({
        id: users.id, username: users.username, email: users.email, displayName: users.displayName,
        avatarUrl: users.avatarUrl, roleId: users.roleId, status: users.status,
        createdAt: users.createdAt, updatedAt: users.updatedAt,
      })
      .from(users).where(filter)
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(perPage).offset((page - 1) * perPage));
    res.status(200).json({
      success: true,
      data: { permission: permissionId, roles: roleIds, items, total: Number(totalRow?.total ?? 0), page, perPage },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/username-suggestions?username=&count=1-10
   * Free usernames near a taken one, for the create form. Admin only, like
   * the availability check: sign-up answers stay the same taken or free.
   * Keep ahead of any GET /users/:id single read, or it is shadowed.
   */
  router.get('/username-suggestions', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const username = typeof req.query.username === 'string' ? req.query.username.trim() : '';
    if (!/^[a-zA-Z0-9_-]{3,30}$/.test(username)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Username may only contain letters, numbers, _ and -, 3-30 characters.');
      return;
    }
    const countRaw = req.query.count === undefined ? '5' : String(req.query.count);
    const count = Number(countRaw);
    if (!/^\d+$/.test(countRaw) || count < 1 || count > 10) {
      sendError(res, 400, 'VALIDATION_ERROR', 'count must be a whole number from 1 to 10.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const takenRows = await execAll(db.select({ username: users.username }).from(users));
    const taken = new Set(takenRows.map((r) => r.username.toLowerCase()));
    if (!taken.has(username.toLowerCase())) {
      sendOk(res, { username, available: true, suggestions: [] });
      return;
    }
    // Numbered first (ann2, ann3…), then separated forms (ann-2, ann_2…),
    // each cut to the 30-character username limit and checked free.
    const candidates: string[] = [];
    for (let n = 2; candidates.length < count && n < 1000; n++) {
      for (const suffix of [`${n}`, `-${n}`, `_${n}`]) {
        const candidate = `${username.slice(0, 30 - suffix.length)}${suffix}`;
        if (candidate.length >= 3 && !taken.has(candidate.toLowerCase()) && !candidates.includes(candidate)) {
          candidates.push(candidate);
          if (candidates.length >= count) break;
        }
      }
    }
    sendOk(res, { username, available: false, suggestions: candidates });
  });

  /**
   * POST /api/v1/users/availability/bulk { usernames?, emails? }
   * Free/taken for many names at once (any letter case), for checking an
   * import list before it runs. Duplicates in the request collapse to one
   * answer, in first-seen order. Admin only, like the single check.
   */
  router.post('/availability/bulk', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = BulkAvailabilitySchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', plainValidationMessage(parsed.error.issues, 'Invalid availability check.'));
      return;
    }
    if (parsed.data.usernames.length === 0 && parsed.data.emails.length === 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Give usernames, email addresses, or both.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const rows = await execAll(db.select({ username: users.username, email: users.email }).from(users));
    const takenUsernames = new Set(rows.map((r) => r.username.toLowerCase()));
    const takenEmails = new Set(rows.map((r) => r.email.toLowerCase()));
    const unique = (values: string[]) => {
      const seen = new Set<string>();
      return values.filter((v) => {
        const key = v.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    sendOk(res, {
      usernames: unique(parsed.data.usernames).map((value) => ({ value, available: !takenUsernames.has(value.toLowerCase()) })),
      emails: unique(parsed.data.emails).map((value) => ({
        value: value.toLowerCase(),
        available: !takenEmails.has(value.toLowerCase()),
      })),
    });
  });

  /**
   * GET /api/v1/users?page=&perPage=&search=
   * Lists users (excluding password hashes), oldest first, 50 a page (at most 200).
   */
  router.get('/:id/activity', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const userId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const user = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, userId)));
    if (!user) {
      res.status(404).json({ success: false, error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { posts, postRevisions, mediaAssets, comments } = schemaFor(db) as Record<string, any>;
    const countWhere = async (table: any, column: any) => {
      if (!table || !column) return 0;
      const [row] = await execAll(db.select({ total: count() }).from(table).where(eq(column, userId)));
      return Number(row?.total ?? 0);
    };
    const [postCount, revisionCount, mediaCount, commentCount] = await Promise.all([
      countWhere(posts, posts?.authorId),
      countWhere(postRevisions, postRevisions?.authorId),
      countWhere(mediaAssets, mediaAssets?.uploadedBy),
      countWhere(comments, comments?.userId),
    ]);
    const lastLogin = await listAudit(db, { actorId: userId, action: 'auth.login', newest: true, limit: 1 }).catch(() => []);
    res.status(200).json({
      success: true,
      data: { userId, posts: postCount, revisions: revisionCount, media: mediaCount, comments: commentCount, lastLoginAt: lastLogin[0]?.at ?? null },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users/privacy/export { email }
   * Everything the site holds about one person, as JSON (tasks 126/127). Audited.
   */
  router.post('/privacy/export', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ email: z.string().trim().max(254).email() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give the email address of the person.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    // Same target-rank rule as editing an account: exporting a stronger
    // account's personal data needs at least that account's rank.
    const target = await execGet(
      db.select({ roleId: users.roleId }).from(users)
        .where(sql`lower(${users.email}) = ${parsed.data.email.toLowerCase()}`),
    );
    if (target && req.userSession?.user) {
      const targetCheck = await canModifyTargetUser(db, req.userSession.user, target.roleId);
      if (!targetCheck.ok) {
        res.status(targetCheck.status ?? 403).json({
          success: false,
          error: {
            code: targetCheck.code ?? 'PRIVILEGE_ESCALATION',
            message: 'You cannot export the personal data of an account whose role has permissions you do not hold.',
            httpStatus: targetCheck.status ?? 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    const data = await exportPersonalData(db, parsed.data.email, req.userSession?.user.id ?? null);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="personal-data.json"');
    res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/users/privacy/erase { email, confirm: true }
   * Super-admin only (export stays users:manage): erasing is irreversible and reaches
   * accounts, comments, form submissions and plugin data. Anonymises the account and
   * comments, deletes form submissions holding that exact address, revokes sessions
   * and credentials, and tells plugins to erase what they hold. Audited.
   */
  router.post('/privacy/erase', requirePermission('users:manage'), requireSuperAdmin('Only a super-admin can erase a person. Ask a super-admin, or use the server command line.'), async (req: Request, res: Response) => {
    const parsed = z.object({ email: z.string().trim().max(254).email(), confirm: z.literal(true) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give the email address and confirm: true. Erasing cannot be undone.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    try {
      const data = await erasePersonalData(db, parsed.data.email, { actorId: req.userSession?.user.id ?? null });
      publicRouteCache.invalidateAll();
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ success: true, data, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    } catch (err) {
      if (err instanceof PrivacyError) {
        res.status(err.httpStatus).json({ success: false, error: { code: err.code, message: err.message, httpStatus: err.httpStatus }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
        return;
      }
      throw err;
    }
  });

  /**
   * POST /api/v1/users/import { users: [{ email, username?, displayName?, roleId }], dryRun? }
   * Bulk invite-only import (at most 100 rows): pending accounts plus a
   * set-your-password link each. Passwords/status are refused per row;
   * duplicates are skipped, never overwritten. dryRun reports without
   * creating or emailing anyone. Audited; invite links make it no-store.
   */
  router.post('/import', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = z
      .object({
        users: z.array(z.unknown()).min(1).max(MAX_IMPORT_USERS),
        dryRun: z.boolean().optional().default(false),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: `Give between 1 and ${MAX_IMPORT_USERS} rows to import.`,
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const result = await importUsers(db, req.userSession!.user, parsed.data.users, {
      dryRun: parsed.data.dryRun,
      siteUrl: getEnvConfig().SITE_URL,
    });
    if (!result.dryRun) {
      await recordAudit(db, {
        actorId: req.userSession!.user.id,
        action: 'user.imported',
        targetType: 'user',
        targetId: null,
        details: { created: result.created, skipped: result.skipped, errors: result.errors },
      });
    }
    res.status(result.dryRun ? 200 : 201).json({
      success: true,
      data: result,
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users
   * Creates a new user with an assigned role.
   */
  /**
   * GET /api/v1/users/mfa-policy
   * Roles whose members must set up two-factor sign-in before using the admin.
   */
  router.get('/mfa-policy', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    res.status(200).json({
      success: true,
      data: { requiredRoles: await getMfaRequiredRoles(db) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * PUT /api/v1/users/mfa-policy { requiredRoles: string[] }
   * Saves the required-two-factor roles. Unknown roles are refused by name;
   * the change applies at once (the policy cache is dropped).
   */
  router.put('/mfa-policy', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = z.object({ requiredRoles: z.array(z.string().trim().min(1).max(40)).max(100) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Send requiredRoles as a list of role ids.', httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const requiredRoles = Array.from(new Set(parsed.data.requiredRoles));
    const { db } = getDatabase(getDbPath());
    const known = new Set((await execAll(db.select({ id: roles.id }).from(roles))).map((r) => r.id));
    const unknown = requiredRoles.filter((r) => !known.has(r));
    if (unknown.length > 0) {
      res.status(422).json({
        success: false,
        error: { code: 'ROLE_NOT_FOUND', message: `Unknown roles: ${unknown.join(', ')}`, httpStatus: 422 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // The same rank rule as editing a role: a manager must not switch the
    // two-factor requirement off (or on) for a role stronger than their own,
    // or `users:manage` alone could strip a super-admin's second factor rule.
    const current = await getMfaRequiredRoles(db);
    const changed = [...new Set([...current, ...requiredRoles])].filter(
      (roleId) => current.includes(roleId) !== requiredRoles.includes(roleId)
    );
    for (const roleId of changed) {
      const check = await canEditRole(db, req.userSession!.user, roleId);
      if (!check.ok) {
        res.status(check.status ?? 403).json({
          success: false,
          error: { code: check.code ?? 'PRIVILEGE_ESCALATION', message: `You cannot change the two-factor rule for the '${roleId}' role.`, httpStatus: check.status ?? 403 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    const nowIso = new Date().toISOString();
    await execRun(
      db.insert(siteSettings)
        .values({ key: 'mfa_required_roles', value: JSON.stringify(requiredRoles), isPublic: false, updatedAt: nowIso })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: JSON.stringify(requiredRoles), isPublic: false, updatedAt: nowIso } })
    );
    resetMfaPolicyCache();
    res.status(200).json({
      success: true,
      data: { requiredRoles },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users/:id/resend-invite
   * Sends a fresh set-your-password link to a pending (invited) account;
   * the earlier link stops working. Active accounts are refused.
   */
  router.post('/:id/resend-invite', requirePermission('users:manage'), async (req: Request, res: Response) => {
    // The answer can carry the invite link: never store it.
    res.setHeader('Cache-Control', 'private, no-store');
    const userId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select().from(users).where(eq(users.id, userId)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
    if (!targetCheck.ok) {
      res.status(targetCheck.status ?? 403).json({
        success: false,
        error: { code: targetCheck.code ?? 'PRIVILEGE_ESCALATION', message: targetCheck.message ?? 'Cannot invite this account.', httpStatus: targetCheck.status ?? 403 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (existing.status !== 'pending') {
      res.status(409).json({
        success: false,
        error: { code: 'USER_NOT_PENDING', message: 'This account is not waiting for an invitation. Use the password reset link instead.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const siteName = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;
    const { emailed, link } = await createInvite(db, { id: existing.id, email: existing.email, displayName: existing.displayName }, {
      siteUrl: getEnvConfig().SITE_URL,
      siteName,
      invitedBy: req.userSession?.user.displayName,
    });
    res.status(200).json({
      success: true,
      data: { emailed, ...(emailed ? {} : { inviteLink: link }) },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * POST /api/v1/users/invite
   * Creates a pending account and emails a "set your password" link (valid 7 days).
   */
/**
   * POST /api/v1/users/bulk { ids, action: suspend|activate|set-role, roleId? }
   * One action for up to 100 accounts, with a result per account: one bad row
   * never blocks the rest. Your own account and the last active super-admin
   * are never suspended or re-roled here; suspending ends that person's
   * sessions at once; a pending invitation is never activated this way (the
   * invited person still has to choose their password).
   */
  router.post('/bulk', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = z
      .object({
        ids: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
        action: z.enum(['suspend', 'activate', 'set-role']),
        roleId: z.string().trim().min(1).max(40).optional(),
      })
      .safeParse(req.body);
    const fail = (status: number, code: string, message: string) =>
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
    if (!parsed.success) return fail(400, 'VALIDATION_ERROR', 'Give 1 to 100 user ids and an action: suspend, activate or set-role.');
    const { action } = parsed.data;
    if (action === 'set-role' && !parsed.data.roleId) return fail(400, 'VALIDATION_ERROR', 'Choose the new role.');
    const { db } = getDatabase(getDbPath());
    if (action === 'set-role') {
      if (!(await execGet(db.select({ id: roles.id }).from(roles).where(eq(roles.id, parsed.data.roleId!))))) {
        return fail(400, 'ROLE_NOT_FOUND', `Role '${parsed.data.roleId}' does not exist.`);
      }
      const assignCheck = await canAssignRole(db, req.userSession!.user, parsed.data.roleId!);
      if (!assignCheck.ok) return fail(assignCheck.status ?? 403, assignCheck.code ?? 'PRIVILEGE_ESCALATION', assignCheck.message ?? 'Cannot assign this role.');
    }
    const ids = [...new Set(parsed.data.ids)];
    const callerId = req.userSession!.user.id;
    let activeSupers = Number(
      (await execGet(db.select({ n: count() }).from(users).where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active')))))?.n ?? 0
    );
    type BulkRow = { id: string; status: 'updated' | 'skipped' | 'error'; code?: string; message?: string };
    const rows: BulkRow[] = [];
    const { sessions } = schemaFor(db);
    for (const id of ids) {
      const target = await execGet(db.select().from(users).where(eq(users.id, id)));
      if (!target) { rows.push({ id, status: 'error', code: 'USER_NOT_FOUND', message: 'User not found.' }); continue; }
      if (id === callerId && action !== 'activate') {
        rows.push({ id, status: 'skipped', code: 'SELF_NOT_ALLOWED', message: 'Your own account is not changed by a bulk action.' });
        continue;
      }
      const targetCheck = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
      if (!targetCheck.ok) {
        rows.push({ id, status: 'error', code: targetCheck.code ?? 'PRIVILEGE_ESCALATION', message: targetCheck.message ?? 'Cannot modify this account.' });
        continue;
      }
      const losesOwner =
        target.roleId === 'super-admin' && target.status === 'active' &&
        (action === 'suspend' || (action === 'set-role' && parsed.data.roleId !== 'super-admin'));
      if (losesOwner && activeSupers <= 1) {
        rows.push({ id, status: 'skipped', code: 'LAST_SUPER_ADMIN', message: 'This is the only active super-admin. Make someone else super-admin first.' });
        continue;
      }
      if (action === 'suspend' && target.status === 'suspended') {
        rows.push({ id, status: 'skipped', code: 'ALREADY_SUSPENDED', message: 'Already switched off.' });
        continue;
      }
      if (action === 'activate' && target.status === 'active') {
        rows.push({ id, status: 'skipped', code: 'ALREADY_ACTIVE', message: 'Already active.' });
        continue;
      }
      if (action === 'activate' && target.status === 'pending') {
        rows.push({ id, status: 'skipped', code: 'PENDING_ACCOUNT', message: 'Waiting for the invitation to be accepted; it cannot be activated here.' });
        continue;
      }
      if (action === 'set-role' && target.roleId === parsed.data.roleId) {
        rows.push({ id, status: 'skipped', code: 'ALREADY_ROLE', message: 'Already has this role.' });
        continue;
      }
      const nowIso = new Date().toISOString();
      if (action === 'set-role') {
        await execRun(db.update(users).set({ roleId: parsed.data.roleId!, updatedAt: nowIso }).where(eq(users.id, id)));
        fireHook('set_user_role', { userId: id, oldRole: target.roleId, newRole: parsed.data.roleId! });
        fireHook('profile_update', { userId: id, username: target.username, displayName: target.displayName, roleId: parsed.data.roleId!, status: target.status });
      } else {
        const status = action === 'suspend' ? 'suspended' : 'active';
        await execRun(db.update(users).set({ status, updatedAt: nowIso }).where(eq(users.id, id)));
        if (action === 'suspend') await execRun(db.delete(sessions).where(eq(sessions.userId, id)));
        fireHook('profile_update', { userId: id, username: target.username, displayName: target.displayName, roleId: target.roleId, status });
      }
      if (losesOwner) activeSupers -= 1;
      rows.push({ id, status: 'updated' });
    }
    const updated = rows.filter((r) => r.status === 'updated').length;
    const skipped = rows.filter((r) => r.status === 'skipped').length;
    const errors = rows.filter((r) => r.status === 'error').length;
    await recordAudit(db, {
      actorId: callerId,
      action: 'user.bulk_updated',
      targetType: 'user',
      targetId: null,
      details: { bulkAction: action, ...(action === 'set-role' ? { roleId: parsed.data.roleId } : {}), updated, skipped, errors },
    });
    res.status(200).json({
      success: true,
      data: { action, updated, skipped, errors, rows },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /** Shared guard for the admin security-recovery routes below. */
  const loadTarget = async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const target = await execGet(db.select().from(users).where(eq(users.id, String(req.params.id))));
    const failWith = (status: number, code: string, message: string) => {
      res.status(status).json({ success: false, error: { code, message, httpStatus: status }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return null;
    };
    if (!target) return failWith(404, 'USER_NOT_FOUND', 'User not found.');
    const check = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!check.ok) return failWith(check.status ?? 403, check.code ?? 'PRIVILEGE_ESCALATION', check.message ?? 'Cannot modify this account.');
    return { db, target };
  };

  /**
   * POST /api/v1/users/:id/reset-two-factor
   * Lost authenticator: an administrator turns two-factor off for another
   * account (the server command line was the only way before). Sessions end
   * too, the owner is emailed, and your own account is refused here so the
   * password check under My account cannot be bypassed.
   */
  router.post('/:id/reset-two-factor', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.userSession!.user.id === String(req.params.id)) {
      res.status(400).json({ success: false, error: { code: 'USE_OWN_ACCOUNT', message: 'Turn off your own two-factor under My account.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const loaded = await loadTarget(req, res);
    if (!loaded) return;
    const { db, target } = loaded;
    if (!(await isTotpEnabled(db, target.id))) {
      res.status(409).json({ success: false, error: { code: 'TOTP_NOT_ENABLED', message: 'Two-factor authentication is not on for this account.', httpStatus: 409 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { sessions } = schemaFor(db);
    const live = await execAll(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, target.id)));
    await disableTotp(db, target.id);
    await clearTotpFailures(target.id).catch(() => undefined);
    await execRun(db.delete(sessions).where(eq(sessions.userId, target.id)));
    notifyCredentialChange(target, 'totp-disabled');
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.two_factor_reset', targetType: 'user', targetId: target.id, details: { sessionsRevoked: live.length } });
    res.status(200).json({ success: true, data: { twoFactorReset: true, sessionsRevoked: live.length }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/users/:id/revoke-credentials { sessions?, applicationPasswords?, passkeys? }
   * Incident response for one account: end the chosen sign-in methods at
   * once, with counts. At least one kind must be chosen. Your own current
   * session is kept when you revoke your own sessions.
   */
  router.post('/:id/revoke-credentials', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = z.object({ sessions: z.boolean().optional(), applicationPasswords: z.boolean().optional(), passkeys: z.boolean().optional() }).safeParse(req.body);
    if (!parsed.success || (!parsed.data.sessions && !parsed.data.applicationPasswords && !parsed.data.passkeys)) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Choose at least one of sessions, applicationPasswords or passkeys to end.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const loaded = await loadTarget(req, res);
    if (!loaded) return;
    const { db, target } = loaded;
    const { sessions, applicationPasswords, passkeys } = schemaFor(db);
    const counts = { sessionsRevoked: 0, applicationPasswordsEnded: 0, passkeysRemoved: 0 };
    if (parsed.data.sessions) {
      const current = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';
      const keepOwn = target.id === req.userSession!.user.id && current;
      const rows = await execAll(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, target.id)));
      counts.sessionsRevoked = rows.filter((r) => !keepOwn || r.id !== hashSessionToken(current)).length;
      await execRun(db.delete(sessions).where(keepOwn ? and(eq(sessions.userId, target.id), ne(sessions.id, hashSessionToken(current))) : eq(sessions.userId, target.id)));
    }
    if (parsed.data.applicationPasswords) {
      counts.applicationPasswordsEnded = (await execAll(db.select({ id: applicationPasswords.id }).from(applicationPasswords).where(eq(applicationPasswords.userId, target.id)))).length;
      await execRun(db.delete(applicationPasswords).where(eq(applicationPasswords.userId, target.id)));
    }
    if (parsed.data.passkeys) {
      counts.passkeysRemoved = (await execAll(db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.userId, target.id)))).length;
      await execRun(db.delete(passkeys).where(eq(passkeys.userId, target.id)));
    }
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.credentials_revoked', targetType: 'user', targetId: target.id, details: { ...counts } });
    res.status(200).json({ success: true, data: counts, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  /**
   * POST /api/v1/users/bulk-resend-invite { ids }
   * Fresh 7-day invitation links for pending accounts (old links die), one
   * result per account; active/suspended accounts are skipped, never
   * re-invited. Links are in the answer only when email is not set up.
   */
  router.post('/bulk-resend-invite', requirePermission('users:manage'), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = z.object({ ids: z.array(z.string().trim().min(1).max(100)).min(1).max(100) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Give 1 to 100 account ids.', httpStatus: 400 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const siteName = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;
    const results: Record<string, unknown>[] = [];
    let resent = 0, skipped = 0, errors = 0;
    for (const id of [...new Set(parsed.data.ids)]) {
      const target = await execGet(db.select().from(users).where(eq(users.id, id)));
      if (!target) { errors++; results.push({ id, status: 'error', code: 'USER_NOT_FOUND' }); continue; }
      const check = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
      if (!check.ok) { errors++; results.push({ id, status: 'error', code: check.code ?? 'PRIVILEGE_ESCALATION' }); continue; }
      if (target.status !== 'pending') { skipped++; results.push({ id, status: 'skipped', code: 'NOT_PENDING' }); continue; }
      const { emailed, link } = await createInvite(db, { id: target.id, email: target.email, displayName: target.displayName }, { siteUrl: getEnvConfig().SITE_URL, siteName, invitedBy: req.userSession?.user.displayName });
      resent++;
      results.push({ id, status: 'resent', emailed, ...(emailed ? {} : { inviteLink: link }) });
    }
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.invites_resent', targetType: 'user', targetId: null, details: { resent, skipped, errors } });
    res.status(200).json({ success: true, data: { resent, skipped, errors, results }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
  });

  router.post('/invite', requirePermission('users:manage'), async (req: Request, res: Response) => {
    // When email is not configured the answer carries the invite link (a
    // plain set-your-password token): never store it.
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = InviteUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid invitation.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const { db } = getDatabase(getDbPath());
    const email = parsed.data.email.toLowerCase();
    if (!(await execGet(db.select().from(roles).where(eq(roles.id, parsed.data.roleId))))) {
      res.status(400).json({
        success: false,
        error: { code: 'ROLE_NOT_FOUND', message: `Role '${parsed.data.roleId}' does not exist.`, httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    const assignCheck = await canAssignRole(db, req.userSession!.user, parsed.data.roleId);
    if (!assignCheck.ok) {
      res.status(assignCheck.status ?? 403).json({
        success: false,
        error: {
          code: assignCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: assignCheck.message ?? 'Cannot assign this role.',
          httpStatus: assignCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    if (await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`))) {
      res.status(409).json({
        success: false,
        error: { code: 'USER_ALREADY_EXISTS', message: 'A user with that email already exists.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Username from the email's local part, made unique with a number when taken.
    // A reserved local part (support@…) becomes support-user, never support.
    let base = (email.split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 26) || 'user';
    if (isReservedUsername(base)) base = `${base}-user`.slice(0, 30);
    let username = base.length >= 3 ? base : `${base}user`;
    for (let n = 2; await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.username}) = ${username.toLowerCase()}`)); n++) {
      username = `${base}${n}`;
    }
    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const displayName = parsed.data.displayName || username;
    await execRun(db.insert(users).values({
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
    }));
    void pluginEngine.hooks.emit('user_register', { userId: id, username, email, roleId: parsed.data.roleId });
    const siteName = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'site_title'))))?.value;
    const { emailed, link } = await createInvite(db, { id, email, displayName }, {
      siteUrl: getEnvConfig().SITE_URL,
      siteName,
      invitedBy: req.userSession?.user.displayName,
    });
    res.status(201).json({
      success: true,
      data: {
        user: { id, username, email, displayName, roleId: parsed.data.roleId, status: 'pending', createdAt: nowIso },
        emailed,
        ...(emailed ? {} : { inviteLink: link }),
      },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  router.post('/', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = CreateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid user input.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const input = parsed.data;
    const normalizedEmail = input.email.toLowerCase();
    if (isReservedUsername(input.username)) {
      res.status(400).json({
        success: false,
        error: { code: 'RESERVED_USERNAME', message: RESERVED_USERNAME_MESSAGE, httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const roleExists = await execGet(db.select().from(roles).where(eq(roles.id, input.roleId)));
    if (!roleExists) {
      res.status(400).json({
        success: false,
        error: {
          code: 'ROLE_NOT_FOUND',
          message: `Role '${input.roleId}' does not exist.`,
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const assignCheck = await canAssignRole(db, req.userSession!.user, input.roleId);
    if (!assignCheck.ok) {
      res.status(assignCheck.status ?? 403).json({
        success: false,
        error: {
          code: assignCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: assignCheck.message ?? 'Cannot assign this role.',
          httpStatus: assignCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const duplicate = await execGet(db
      .select({ id: users.id })
      .from(users)
      .where(or(sql`lower(${users.email}) = ${normalizedEmail}`, sql`lower(${users.username}) = ${input.username.toLowerCase()}`)));

    if (duplicate) {
      res.status(409).json({
        success: false,
        error: {
          code: 'USER_ALREADY_EXISTS',
          message: 'A user with that username or email already exists.',
          httpStatus: 409,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const id = randomUUID();
    const nowIso = new Date().toISOString();
    const passwordHash = await hashPassword(input.password);

    await execRun(db.insert(users)
      .values({
        id,
        username: input.username,
        email: normalizedEmail,
        passwordHash,
        displayName: input.displayName,
        roleId: input.roleId,
        status: input.status,
        createdAt: nowIso,
        updatedAt: nowIso,
      }));

    void pluginEngine.hooks.emit('user_register', {
      userId: id,
      username: input.username,
      email: normalizedEmail,
      roleId: input.roleId,
    });

    res.status(201).json({
      success: true,
      data: {
        user: {
          id,
          username: input.username,
          email: normalizedEmail,
          displayName: input.displayName,
          roleId: input.roleId,
          status: input.status,
          createdAt: nowIso,
        },
      },
      meta: { timestamp: nowIso, version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users/:id/permissions
   * The permissions one person effectively holds through their role,
   * sorted and grouped by area (the part before ':'). No email or other
   * personal data. The same target-rank rule as editing the account: a
   * stronger account's permissions need at least that account's rank.
   */
  router.get('/:id/permissions', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const userId = String(req.params.id);
    const { db } = getDatabase(getDbPath());
    const target = await execGet(
      db.select({ id: users.id, username: users.username, roleId: users.roleId }).from(users).where(eq(users.id, userId))
    );
    if (!target) {
      sendError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!targetCheck.ok) {
      sendError(res, targetCheck.status ?? 403, targetCheck.code ?? 'PRIVILEGE_ESCALATION', 'You cannot see the permissions of an account whose role has permissions you do not hold.');
      return;
    }
    const [role, rolePerms, allPermissions] = await Promise.all([
      execGet(db.select().from(roles).where(eq(roles.id, target.roleId))),
      execAll(db.select({ permissionId: rolePermissions.permissionId }).from(rolePermissions).where(eq(rolePermissions.roleId, target.roleId))),
      execAll(db.select().from(permissions)),
    ]);
    const descriptionById = new Map(allPermissions.map((p) => [p.id, p.description]));
    const permissionIds = Array.from(new Set(rolePerms.map((p) => p.permissionId))).sort();
    const groups: Record<string, string[]> = {};
    for (const id of permissionIds) {
      const area = id.includes(':') ? id.slice(0, id.indexOf(':')) : 'other';
      (groups[area] ??= []).push(id);
    }
    sendOk(res, {
      userId: target.id,
      username: target.username,
      roleId: target.roleId,
      roleName: role?.name ?? target.roleId,
      count: permissionIds.length,
      permissions: permissionIds,
      groups,
      details: permissionIds.map((id) => ({ id, description: descriptionById.get(id) ?? '' })),
    });
  });

  /**
   * GET /api/v1/users/:id/role-history?limit=1-100
   * Role changes for one person from the audit log, newest first, with
   * who made each change. The role they started with is not in the log,
   * so an account that never changed role answers an empty list.
   */
  router.get('/:id/role-history', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const userId = String(req.params.id);
    const limitRaw = req.query.limit === undefined ? '50' : String(req.query.limit);
    const limit = Number(limitRaw);
    if (!/^\d+$/.test(limitRaw) || limit < 1 || limit > 100) {
      sendError(res, 400, 'VALIDATION_ERROR', 'limit must be a whole number from 1 to 100.');
      return;
    }
    const { db } = getDatabase(getDbPath());
    const target = await execGet(
      db.select({ id: users.id, username: users.username, roleId: users.roleId }).from(users).where(eq(users.id, userId))
    );
    if (!target) {
      sendError(res, 404, 'USER_NOT_FOUND', 'User not found.');
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, target.roleId);
    if (!targetCheck.ok) {
      sendError(res, targetCheck.status ?? 403, targetCheck.code ?? 'PRIVILEGE_ESCALATION', 'You cannot see the role history of an account whose role has permissions you do not hold.');
      return;
    }
    const entries = await listAudit(db, { action: 'user.role_changed', targetId: userId, newest: true, limit });
    const actorNames = await auditActorNames(db, entries);
    sendOk(res, {
      userId: target.id,
      username: target.username,
      currentRoleId: target.roleId,
      items: entries.map((entry) => {
        const details = (entry.details ?? {}) as { from?: unknown; to?: unknown };
        return {
          at: entry.at,
          from: typeof details.from === 'string' ? details.from : null,
          to: typeof details.to === 'string' ? details.to : null,
          actorId: entry.actorId,
          actorName: entry.actorId ? (actorNames[entry.actorId] ?? null) : null,
        };
      }),
    });
  });

  /**
   * PATCH /api/v1/users/:id
   * Updates user display name, role, status, or password.
   */
  router.patch('/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const userId = String(req.params.id);
    const parsed = UpdateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: plainValidationMessage(parsed.error.issues, 'Invalid user update payload.'),
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (Object.values(parsed.data).every((v) => v === undefined)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Nothing to change: send a name, email, role, status or password.', httpStatus: 400 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select().from(users).where(eq(users.id, userId)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found.',
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const currentDto = {
      id: existing.id, username: existing.username, email: existing.email, displayName: existing.displayName,
      avatarUrl: existing.avatarUrl, roleId: existing.roleId, status: existing.status,
      createdAt: existing.createdAt, updatedAt: existing.updatedAt,
    };
    if (ifMatchFailed(req, currentDto)) {
      res.set('ETag', etagOf(currentDto));
      res.status(412).json({ success: false, error: { code: 'PRECONDITION_FAILED', message: 'This account changed since you loaded it. Reload and try again.', httpStatus: 412 }, meta: { timestamp: new Date().toISOString(), version: API_VERSION } });
      return;
    }
    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
    if (!targetCheck.ok) {
      res.status(targetCheck.status ?? 403).json({
        success: false,
        error: {
          code: targetCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: targetCheck.message ?? 'Cannot modify this account.',
          httpStatus: targetCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // Nobody changes their own role or switches their own account off here:
    // one mistaken save would lock them out, and another administrator can
    // always do it deliberately. Name, email rules and password are unaffected.
    if (
      req.userSession!.user.id === userId &&
      ((parsed.data.roleId !== undefined && parsed.data.roleId !== existing.roleId) ||
        (parsed.data.status !== undefined && parsed.data.status !== existing.status))
    ) {
      res.status(400).json({
        success: false,
        error: {
          code: 'CANNOT_CHANGE_SELF',
          message: 'You cannot change your own role or switch your own account off. Ask another administrator.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    if (parsed.data.email !== undefined && parsed.data.email.toLowerCase() !== existing.email) {
      const ownAccount = req.userSession!.user.id === userId;
      const taken = await execGet(db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${parsed.data.email.toLowerCase()}`));
      if (ownAccount || taken) {
        res.status(ownAccount ? 400 : 409).json({
          success: false,
          error: ownAccount
            ? { code: 'USE_OWN_ACCOUNT', message: 'Change your own email under My account.', httpStatus: 400 }
            : { code: 'USER_ALREADY_EXISTS', message: 'Another account already uses this email address.', httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    if (parsed.data.username !== undefined && parsed.data.username !== existing.username) {
      const wanted = parsed.data.username.toLowerCase();
      if (RESERVED_USERNAMES.has(wanted) && wanted !== existing.username.toLowerCase()) {
        res.status(400).json({
          success: false,
          error: { code: 'RESERVED_USERNAME', message: 'That username is reserved.', httpStatus: 400 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const clash = await execGet(
        db.select({ id: users.id }).from(users)
          .where(and(sql`lower(${users.username}) = ${wanted}`, ne(users.id, userId))),
      );
      if (clash) {
        res.status(409).json({
          success: false,
          error: { code: 'USER_ALREADY_EXISTS', message: 'Another account already uses this username.', httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    // A site must keep someone who can manage it: nobody else can give the super-admin role back.
    const losesOwner =
      existing.roleId === 'super-admin' &&
      existing.status === 'active' &&
      ((parsed.data.roleId !== undefined && parsed.data.roleId !== 'super-admin') || (parsed.data.status !== undefined && parsed.data.status !== 'active'));
    if (losesOwner) {
      const other = await execGet(
        db.select({ id: users.id }).from(users).where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'), ne(users.id, userId)))
      );
      if (!other) {
        res.status(409).json({
          success: false,
          error: { code: 'LAST_SUPER_ADMIN', message: 'This is the only active super-admin. Make someone else super-admin first.', httpStatus: 409 },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }

    const updateValues: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };

    if (parsed.data.username !== undefined) updateValues.username = parsed.data.username;
    if (parsed.data.displayName !== undefined) updateValues.displayName = parsed.data.displayName;
    if (parsed.data.status !== undefined) updateValues.status = parsed.data.status;
    if (parsed.data.roleId !== undefined) {
      const roleExists = await execGet(db.select().from(roles).where(eq(roles.id, parsed.data.roleId)));
      if (!roleExists) {
        res.status(400).json({
          success: false,
          error: {
            code: 'ROLE_NOT_FOUND',
            message: `Role '${parsed.data.roleId}' does not exist.`,
            httpStatus: 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      const assignCheck = await canAssignRole(db, req.userSession!.user, parsed.data.roleId);
      if (!assignCheck.ok) {
        res.status(assignCheck.status ?? 403).json({
          success: false,
          error: {
            code: assignCheck.code ?? 'PRIVILEGE_ESCALATION',
            message: assignCheck.message ?? 'Cannot assign this role.',
            httpStatus: assignCheck.status ?? 403,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
      updateValues.roleId = parsed.data.roleId;
    }
    if (parsed.data.password !== undefined) {
      updateValues.passwordHash = await hashPassword(parsed.data.password);
    }

    await execRun(db.update(users).set(updateValues).where(eq(users.id, userId)));
    if (parsed.data.email !== undefined) await changeEmail(db, userId, parsed.data.email);
    if (parsed.data.status !== undefined && parsed.data.status !== 'active') {
      // Switching an account off ends its sessions for good: without this a
      // cookie from before the suspension works again after reactivation.
      const { sessions } = schemaFor(db);
      await execRun(db.delete(sessions).where(eq(sessions.userId, userId)));
    }
    if (updateValues.passwordHash) {
      // Tell the address on file before this update (an email change in the same request must not hide it).
      notifyCredentialChange(existing, 'password');
      // A new password ends the user's sessions (say a stolen cookie); the caller's own session stays.
      const current = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';
      const { sessions, applicationPasswords } = schemaFor(db);
      await execRun(db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, hashSessionToken(current)))));
      // Like a password reset by email: an admin-set password also ends the
      // application passwords, or a leaked one would survive the change.
      await execRun(db.delete(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
    }

    const updated = await execGet(db
      .select({
        id: users.id,
        username: users.username,
        email: users.email,
        displayName: users.displayName,
        roleId: users.roleId,
        status: users.status,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, userId)));

    // Ids and names only (no email or password) for plugins.
    if (updated) {
      fireHook('profile_update', { userId, username: updated.username, displayName: updated.displayName, roleId: updated.roleId, status: updated.status });
      if (updated.username !== existing.username) {
        // Author addresses carry the username, so cached public pages go.
        publicRouteCache.invalidateAll();
        await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.username_changed', targetType: 'user', targetId: userId, details: { from: existing.username, to: updated.username } });
      }
      if (updated.roleId !== existing.roleId) {
        fireHook('set_user_role', { userId, oldRole: existing.roleId, newRole: updated.roleId });
        await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.role_changed', targetType: 'user', targetId: userId, details: { from: existing.roleId, to: updated.roleId } });
      }
    }

    res.status(200).json({
      success: true,
      data: { user: updated },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * DELETE /api/v1/users/:id
   * Deletes a user (cannot delete self).
   */
  router.delete('/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const userId = String(req.params.id);
    if (req.userSession?.user.id === userId) {
      res.status(400).json({
        success: false,
        error: {
          code: 'CANNOT_DELETE_SELF',
          message: 'You cannot delete your own active administrator account.',
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const existing = await execGet(
      db.select({ id: users.id, username: users.username, roleId: users.roleId }).from(users).where(eq(users.id, userId))
    );
    if (!existing) {
      res.status(404).json({
        success: false,
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found.',
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const targetCheck = await canModifyTargetUser(db, req.userSession!.user, existing.roleId);
    if (!targetCheck.ok) {
      res.status(targetCheck.status ?? 403).json({
        success: false,
        error: {
          code: targetCheck.code ?? 'PRIVILEGE_ESCALATION',
          message: targetCheck.message ?? 'Cannot delete this account.',
          httpStatus: targetCheck.status ?? 403,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    // Posts, revisions and media belong to someone: hand them over, or say that a new owner is needed.
    const { posts, postRevisions, mediaAssets } = schemaFor(db);
    const count = async (table: typeof posts | typeof postRevisions | typeof mediaAssets, column: Parameters<typeof eq>[0]) =>
      Number((await execGet(db.select({ n: sql<number>`count(*)` }).from(table).where(eq(column, userId))))?.n ?? 0);
    const owned = {
      posts: await count(posts, posts.authorId),
      revisions: await count(postRevisions, postRevisions.authorId),
      media: await count(mediaAssets, mediaAssets.uploadedBy),
    };
    const newOwner = typeof req.query.reassignTo === 'string' ? req.query.reassignTo : '';
    // A named new owner is checked even when there is nothing to hand over:
    // a mistyped id must fail plainly, not delete the account anyway.
    if (newOwner) {
      const target =
        newOwner !== userId
          ? await execGet(db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, newOwner)))
          : undefined;
      if (!target || target.status !== 'active') {
        const inactive = Boolean(target);
        res.status(inactive ? 409 : 400).json({
          success: false,
          error: {
            code: inactive ? 'REASSIGN_TARGET_INACTIVE' : 'REASSIGN_TARGET_INVALID',
            message: 'Choose an active account to receive this content.',
            httpStatus: inactive ? 409 : 400,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    if (owned.posts + owned.revisions + owned.media > 0) {
      const target = newOwner ? await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, newOwner))) : undefined;
      if (!target) {
        res.status(409).json({
          success: false,
          error: {
            code: 'USER_HAS_CONTENT',
            message: `This user has ${owned.posts} post(s) and ${owned.media} media file(s). Choose who should own them (reassignTo).`,
            details: owned,
            httpStatus: 409,
          },
          meta: { timestamp: new Date().toISOString(), version: API_VERSION },
        });
        return;
      }
    }
    await execTransaction(db, async (tx) => {
      if (newOwner) {
        await execRun(tx.update(posts).set({ authorId: newOwner }).where(eq(posts.authorId, userId)));
        await execRun(tx.update(postRevisions).set({ authorId: newOwner }).where(eq(postRevisions.authorId, userId)));
        await execRun(tx.update(mediaAssets).set({ uploadedBy: newOwner }).where(eq(mediaAssets.uploadedBy, userId)));
      }
      await execRun(tx.delete(users).where(eq(users.id, userId)));
    });
    publicRouteCache.invalidateAll();
    await deleteMemberLevels(userId).catch(() => undefined);
    fireHook('delete_user', { userId, roleId: existing.roleId });
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'user.deleted', targetType: 'user', targetId: userId, details: { username: existing.username, roleId: existing.roleId } });
    res.status(200).json({
      success: true,
      data: { deletedId: userId },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  router.get('/:id', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const user = await execGet(db
      .select({
        id: users.id,
        username: users.username,
        email: users.email,
        displayName: users.displayName,
        avatarUrl: users.avatarUrl,
        roleId: users.roleId,
        status: users.status,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.id, String(req.params.id))));
    if (!user) {
      res.status(404).json({
        success: false,
        error: { code: 'USER_NOT_FOUND', message: 'User not found.', httpStatus: 404 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: { user },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  return router;
}
