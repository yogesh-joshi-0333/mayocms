import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { can } from '../../src/server/services/auth/policy.js';

describe('can(actor, permission)', () => {
  it('refuses nobody-actors and missing permissions', () => {
    expect(can(null, 'posts:read')).toBe(false);
    expect(can({ roleId: 'moderator', permissions: ['posts:update'] }, 'comments:moderate')).toBe(false);
  });
  it('allows a custom role that holds the permission, and the super-admin always', () => {
    expect(can({ roleId: 'moderator', permissions: ['comments:moderate'] }, 'comments:moderate')).toBe(true);
    expect(can({ roleId: 'moderator', permissions: ['comments:moderate'] }, 'users:manage')).toBe(false);
    expect(can({ roleId: 'super-admin', permissions: [] }, 'anything:new')).toBe(true);
  });
});

describe('migration 0018 keeps existing access', () => {
  it('grants comments:moderate and forms:manage to super-admin, admin and editor only', () => {
    const dir = join(process.cwd(), 'src', 'server', 'db', 'migrations');
    const db = new Database(':memory:');
    db.exec('CREATE TABLE roles (id TEXT PRIMARY KEY); CREATE TABLE permissions (id TEXT PRIMARY KEY, description TEXT NOT NULL); CREATE TABLE role_permissions (role_id TEXT, permission_id TEXT, PRIMARY KEY (role_id, permission_id));');
    for (const r of ['super-admin', 'admin', 'editor', 'author', 'contributor', 'subscriber', 'custom']) db.prepare('INSERT INTO roles VALUES (?)').run(r);
    const file = readdirSync(dir).find((f) => f.startsWith('0018_'))!;
    const sql = readFileSync(join(dir, file), 'utf8').split('--> statement-breakpoint');
    for (let i = 0; i < 2; i++) for (const stmt of sql) db.exec(stmt); // twice: idempotent
    const rows = db.prepare("SELECT role_id, permission_id FROM role_permissions ORDER BY 1,2").all() as { role_id: string; permission_id: string }[];
    expect(rows.map((r) => `${r.role_id}:${r.permission_id}`)).toEqual([
      'admin:comments:moderate', 'admin:forms:manage', 'editor:comments:moderate', 'editor:forms:manage', 'super-admin:comments:moderate', 'super-admin:forms:manage',
    ]);
  });
});
