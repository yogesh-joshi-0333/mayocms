/**
 * @module routes/users.ts
 * @description User & Role management CRUD endpoints (/api/v1/users).
 *
 * Related: TASK-205, FR-AUTH-002
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../db/client.js';
import { execAll, execGet, execRun } from '../db/async-adapter.js';
import { roles, users } from '../db/schema.js';
import { requirePermission } from '../middleware/auth.js';
import { hashPassword } from '../services/auth/password.js';
import { pluginEngine } from '../services/plugins/plugin-engine.js';
import { getSiteDir } from '../config/paths.js';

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
  displayName: z.string().trim().min(1).max(100).optional(),
  roleId: z.string().min(1).optional(),
  status: z.enum(['active', 'suspended', 'pending']).optional(),
  password: z
    .string()
    .min(8)
    .max(100)
    .regex(/[a-z]/)
    .regex(/[A-Z]/)
    .regex(/[0-9]/)
    .optional(),
});

function getDbPath(): string {
  const baseDir = getSiteDir();
  return process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
}

export function usersRouter(): Router {
  const router = Router();

  /**
   * GET /api/v1/users/roles
   * Lists all available RBAC roles.
   */
  router.get('/roles', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
    const allRoles = await execAll(db.select().from(roles));

    res.status(200).json({
      success: true,
      data: { items: allRoles },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * GET /api/v1/users
   * Lists all users (excluding password hashes).
   */
  router.get('/', requirePermission('users:manage'), async (_req: Request, res: Response) => {
    const { db } = getDatabase(getDbPath());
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
      .from(users));

    res.status(200).json({
      success: true,
      data: { items },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  /**
   * POST /api/v1/users
   * Creates a new user with an assigned role.
   */
  router.post('/', requirePermission('users:manage'), async (req: Request, res: Response) => {
    const parsed = CreateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid user input.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
      meta: { timestamp: nowIso, version: '1.0.0' },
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
          message: 'Invalid user update payload.',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          httpStatus: 400,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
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
          meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
        });
        return;
      }
      updateValues.roleId = parsed.data.roleId;
    }
    if (parsed.data.password !== undefined) {
      updateValues.passwordHash = await hashPassword(parsed.data.password);
    }

    await execRun(db.update(users).set(updateValues).where(eq(users.id, userId)));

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

    res.status(200).json({
      success: true,
      data: { user: updated },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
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
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    const { db } = getDatabase(getDbPath());
    const existing = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, userId)));
    if (!existing) {
      res.status(404).json({
        success: false,
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found.',
          httpStatus: 404,
        },
        meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
      });
      return;
    }

    await execRun(db.delete(users).where(eq(users.id, userId)));
    res.status(200).json({
      success: true,
      data: { deletedId: userId },
      meta: { timestamp: new Date().toISOString(), version: '1.0.0' },
    });
  });

  return router;
}
