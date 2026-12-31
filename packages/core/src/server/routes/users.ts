/**
 * @module routes/users.ts
 * @description User & Role management CRUD endpoints (/api/v1/users).
 *
 * Related: TASK-205, FR-AUTH-002
 */

import { recordAudit } from '../services/audit/audit-log-service.js';
import { fireHook } from '../services/plugins/core-hooks.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { and, asc, count, eq, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, schemaFor } from '../db/client.js';
import { getSessionCookieName, hashSessionToken } from '../services/auth/auth-service.js';
import { execAll, execGet, execRun, execTransaction } from '../db/async-adapter.js';
import { ensureAuditPermission } from '../services/audit/audit-log-service.js';
import { permissions, rolePermissions, roles, siteSettings, users } from '../db/schema.js';
import { requirePermission, requireSuperAdmin } from '../middleware/auth.js';
import {
  canAssignRole,
  canEditRole,
  canModifyTargetUser,
  checkAddedPermissions,
} from '../services/auth/role-rules.js';
import { hashPassword } from '../services/auth/password.js';
import { changeEmail, createInvite, NewPasswordSchema } from '../services/auth/password-reset.js';
import { notifyCredentialChange } from '../services/auth/credential-notice.js';
import { publicRouteCache } from '../services/cache/route-cache.js';
import { getEnvConfig } from '../config/env.js';
import { randomBytes } from 'node:crypto';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { deleteMemberLevels } from '../services/plugins/plugin-members.js';
import { getSiteDir } from '../config/paths.js';
import { API_VERSION } from '../http/api-version.js';
import { plainValidationMessage } from '../http/validation-message.js';
import { erasePersonalData, exportPersonalData, PrivacyError } from '../services/privacy/personal-data.js';

const InviteUserSchema = z.object({
  email: z.string().trim().email(),
  displayName: z.string().trim().max(100).optional(),
  roleId: z.string().trim().min(1),
});

const CreateUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(30)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
  email: z.string().trim().email(),
  displayName: z.string().trim().min(1).max(100),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/[a-z]/, 'Password must include a lowercase letter')
    .regex(/[A-Z]/, 'Password must include an uppercase letter')
    .regex(/[0-9]/, 'Password must include a number'),
  roleId: z.string().min(1),
  status: z.enum(['active', 'suspended', 'pending']).optional().default('active'),
});

const UpdateUserSchema = z.object({
  email: z.string().trim().max(254).email().optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
  roleId: z.string().min(1).optional(),
  status: z.enum(['active', 'suspended', 'pending']).optional(),
  password: NewPasswordSchema.optional(),
});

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
    .regex(/^[a-z0-9-]+$/, 'Role ID may only contain lowercase letters, numbers, and hyphens')
    .optional(),
  name: z.string().trim().min(1, 'Role name is required').max(60),
  description: z.string().trim().max(200).optional().default(''),
  permissions: z.array(z.string().trim().min(1)).optional().default([]),
});

const UpdateRoleSchema = z.object({
  name: z.string().trim().min(1, 'Role name is required').max(60).optional(),
  description: z.string().trim().max(200).optional(),
  permissions: z.array(z.string().trim().min(1)).optional(),
});

function slugifyRoleId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export function usersRouter(): Router {
  const router = Router();
  // Sites made before audit:read existed: the role screens must know it.
  router.use('/roles', (_req, _res, next) => {
    ensureAuditPermission(getDatabase(getDbPath())).then(() => next(), next);
  });

  /**
   * GET /api/v1/users/roles
   * Lists all available RBAC roles with their permissions and user counts.
   */
  router.get('/roles', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const [allRoles, allRolePerms, usersPerRole, allPermissions] = await Promise.all([
      execAll(db.select().from(roles)),
      execAll(db.select().from(rolePermissions)),
      execAll(db.select({ roleId: users.roleId, total: count() }).from(users).groupBy(users.roleId)),
      execAll(db.select().from(permissions)),
    ]);

    const permsByRole = new Map<string, string[]>();
    for (const rp of allRolePerms) {
      const list = permsByRole.get(rp.roleId) ?? [];
      list.push(rp.permissionId);
      permsByRole.set(rp.roleId, list);
    }

    const userCountByRole = new Map(usersPerRole.map((row) => [row.roleId, Number(row.total)]));

    const items = allRoles.map((r) => ({
      ...r,
      permissions: permsByRole.get(r.id) ?? [],
      userCount: userCountByRole.get(r.id) ?? 0,
    }));

    res.status(200).json({
      success: true,
      data: { items, availablePermissions: allPermissions },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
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
          message: 'Invalid role payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    const roleId = parsed.data.id ?? slugifyRoleId(parsed.data.name);
    if (!roleId || roleId.length < 2 || !/^[a-z0-9-]+$/.test(roleId)) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid role ID.', httpStatus: 400 },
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
          message: 'Invalid role update payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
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

    const assignedUser = await execGet(db.select({ id: users.id }).from(users).where(eq(users.roleId, id)));
    if (assignedUser) {
      res.status(409).json({
        success: false,
        error: {
          code: 'ROLE_IN_USE',
          message: 'Cannot delete a role that is currently assigned to one or more users.',
          httpStatus: 409,
        },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }

    await execRun(db.delete(roles).where(eq(roles.id, id)));
    await recordAudit(db, { actorId: req.userSession!.user.id, action: 'role.deleted', targetType: 'role', targetId: id });
    res.status(200).json({
      success: true,
      data: { deleted: true, id },
      meta: { timestamp: new Date().toISOString(), version: API_VERSION },
    });
  });

  /**
   * GET /api/v1/users?page=&perPage=&search=&roleId=
   * Lists users (excluding password hashes), oldest first, 50 a page (at most 200).
   * An unknown roleId is refused (400), never silently treated as "all roles".
   */
  router.get('/', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const page = Math.max(1, Math.trunc(Number(req.query.page)) || 1);
    const perPage = Math.min(200, Math.max(1, Math.trunc(Number(req.query.perPage)) || 50));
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
    // "!" escapes LIKE wildcards the same way on SQLite, PostgreSQL and MySQL.
    const pattern = `%${search.replace(/[!%_]/g, '!$&')}%`;
    const conditions = [
      ...(search ? [or(...[users.username, users.email, users.displayName].map((column) => sql`lower(${column}) like ${pattern} escape '!'`))] : []),
      ...(roleId ? [eq(users.roleId, roleId)] : []),
    ];
    const filter = conditions.length ? and(...conditions) : undefined;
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
      .orderBy(asc(users.createdAt), asc(users.id))
      .limit(perPage)
      .offset((page - 1) * perPage));

    res.status(200).json({
      success: true,
      data: { items, total: Number(totalRow?.total ?? 0), page, perPage },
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
   * POST /api/v1/users
   * Creates a new user with an assigned role.
   */
  /**
   * POST /api/v1/users/invite
   * Creates a pending account and emails a "set your password" link (valid 7 days).
   */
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
          message: 'Invalid invitation.',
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
    if (await execGet(db.select({ id: users.id }).from(users).where(eq(users.email, email)))) {
      res.status(409).json({
        success: false,
        error: { code: 'USER_ALREADY_EXISTS', message: 'A user with that email already exists.', httpStatus: 409 },
        meta: { timestamp: new Date().toISOString(), version: API_VERSION },
      });
      return;
    }
    // Username from the email's local part, made unique with a number when taken.
    const base = (email.split('@')[0] ?? 'user').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 26) || 'user';
    let username = base.length >= 3 ? base : `${base}user`;
    for (let n = 2; await execGet(db.select({ id: users.id }).from(users).where(eq(users.username, username))); n++) {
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
      .where(or(eq(users.email, normalizedEmail), eq(users.username, input.username))));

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
          message: parsed.error.issues[0]?.message ?? 'Invalid user update payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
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

    if (parsed.data.email !== undefined && parsed.data.email.toLowerCase() !== existing.email) {
      const ownAccount = req.userSession!.user.id === userId;
      const taken = await execGet(db.select({ id: users.id }).from(users).where(eq(users.email, parsed.data.email.toLowerCase())));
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
    if (updateValues.passwordHash) {
      // Tell the address on file before this update (an email change in the same request must not hide it).
      notifyCredentialChange(existing, 'password');
      // A new password ends the user's sessions (say a stolen cookie); the caller's own session stays.
      const current = (req.cookies as Record<string, string | undefined> | undefined)?.[getSessionCookieName()] ?? '';
      const { sessions } = schemaFor(db);
      await execRun(db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, hashSessionToken(current)))));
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
    if (owned.posts + owned.revisions + owned.media > 0) {
      const target = newOwner && newOwner !== userId ? await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, newOwner))) : undefined;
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

  return router;
}
