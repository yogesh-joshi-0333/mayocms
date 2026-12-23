import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

describe('G13: roles editor API (CRUD, built-in protection, privilege escalation, enforcement)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let superCookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, cookie = superCookie) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-g13-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    await send(
      'POST',
      '/api/v1/setup/install',
      {
        siteTitle: 'Roles',
        tagline: 't',
        adminUsername: 'superadmin',
        adminEmail: 'super@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      },
      ''
    );
    const login = await send('POST', '/api/v1/auth/login', { email: 'superadmin', password: 'SuperSecret123!' }, '');
    superCookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('creates, updates, and deletes a custom role, and enforces its permissions on user requests', async () => {
    const createRes = await send('POST', '/api/v1/users/roles', {
      name: 'Reviewer',
      description: 'Can read and publish posts',
      permissions: ['posts:read', 'posts:publish'],
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { data: { id: string; permissions: string[] } }).data;
    expect(created.id).toBe('reviewer');
    expect(created.permissions).toEqual(['posts:read', 'posts:publish']);

    // Create a user with this custom role
    const userRes = await send('POST', '/api/v1/users', {
      username: 'rev1',
      email: 'rev1@example.com',
      displayName: 'Rev One',
      password: 'UserSecret123!',
      roleId: created.id,
    });
    expect(userRes.status).toBe(201);
    const userId = ((await userRes.json()) as { data: { user: { id: string } } }).data.user.id;

    // Cannot delete a role in use (409)
    const inUseDel = await send('DELETE', `/api/v1/users/roles/${created.id}`);
    expect(inUseDel.status).toBe(409);

    // Log in as rev1 and verify custom role permissions apply
    const revLogin = await send('POST', '/api/v1/auth/login', { email: 'rev1', password: 'UserSecret123!' }, '');
    const revCookie = (revLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    expect((await send('GET', '/api/v1/content/post', undefined, revCookie)).status).toBe(200);
    expect((await send('POST', '/api/v1/content/post', { title: 'Nope' }, revCookie)).status).toBe(403);

    // Update role to add posts:create
    const patchRes = await send('PATCH', `/api/v1/users/roles/${created.id}`, {
      name: 'Senior Reviewer',
      permissions: ['posts:read', 'posts:create', 'posts:publish'],
    });
    expect(patchRes.status).toBe(200);
    expect((await send('POST', '/api/v1/content/post', { title: 'Now Allowed' }, revCookie)).status).toBe(201);

    // Reassign user to subscriber, then delete custom role
    await send('PATCH', `/api/v1/users/${userId}`, { roleId: 'subscriber' });
    const delRes = await send('DELETE', `/api/v1/users/roles/${created.id}`);
    expect(delRes.status).toBe(200);
  });

  it('protects built-in roles, rejects unknown permissions, and blocks privilege escalation', async () => {
    // Built-in role cannot be deleted
    expect((await send('DELETE', '/api/v1/users/roles/editor')).status).toBe(403);
    // super-admin cannot be edited
    expect((await send('PATCH', '/api/v1/users/roles/super-admin', { name: 'Hacked', permissions: ['posts:read'] })).status).toBe(403);
    // Unknown permission rejected
    expect((await send('POST', '/api/v1/users/roles', { name: 'Bad', permissions: ['root:all'] })).status).toBe(400);

    // Create an admin user (has users:manage, does NOT have plugins:manage, is NOT super-admin)
    await send('POST', '/api/v1/users', {
      username: 'subadmin',
      email: 'subadmin@example.com',
      displayName: 'Sub Admin',
      password: 'UserSecret123!',
      roleId: 'admin',
    });
    const subLogin = await send('POST', '/api/v1/auth/login', { email: 'subadmin', password: 'UserSecret123!' }, '');
    const subCookie = (subLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Admin cannot grant plugins:manage (doesn't have it)
    const esc1 = await send('POST', '/api/v1/users/roles', { name: 'Esc1', permissions: ['plugins:manage'] }, subCookie);
    expect(esc1.status).toBe(403);

    // Non-super-admin cannot grant users:manage
    const esc2 = await send('POST', '/api/v1/users/roles', { name: 'Esc2', permissions: ['users:manage'] }, subCookie);
    expect(esc2.status).toBe(403);
  });

  it('A1: role editing checks only ADDED permissions (keeps existing users:manage)', async () => {
    const subLogin = await send('POST', '/api/v1/auth/login', { email: 'subadmin', password: 'UserSecret123!' }, '');
    const subCookie = (subLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const rolesRes = (await (await send('GET', '/api/v1/users/roles')).json()) as {
      data: { items: Array<{ id: string; permissions: string[] }> };
    };
    const adminRole = rolesRes.data.items.find((r) => r.id === 'admin')!;
    expect(adminRole.permissions).toContain('users:manage');

    // Admin edits admin role's name/description while keeping its existing permissions (including users:manage) -> 200
    const keepRes = await send(
      'PATCH',
      '/api/v1/users/roles/admin',
      {
        name: 'Site Administrator',
        description: 'Updated description',
        permissions: adminRole.permissions,
      },
      subCookie
    );
    expect(keepRes.status).toBe(200);
    const keepJson = (await keepRes.json()) as { data: { permissions: string[]; name: string } };
    expect(keepJson.data.name).toBe('Site Administrator');
    expect(keepJson.data.permissions).toContain('users:manage');

    // Admin tries to ADD plugins:manage to admin role -> 403
    const addPlugins = await send(
      'PATCH',
      '/api/v1/users/roles/admin',
      { permissions: [...adminRole.permissions, 'plugins:manage'] },
      subCookie
    );
    expect(addPlugins.status).toBe(403);

    // Admin tries to ADD users:manage to editor role (which doesn't have it) -> 403
    const editorRole = rolesRes.data.items.find((r) => r.id === 'editor')!;
    const addUsersManage = await send(
      'PATCH',
      '/api/v1/users/roles/editor',
      { permissions: [...editorRole.permissions, 'users:manage'] },
      subCookie
    );
    expect(addUsersManage.status).toBe(403);
  });

  it('a role that only manages users cannot edit, empty or delete a role with more permissions', async () => {
    const mk = async (body: unknown) => ((await (await send('POST', '/api/v1/users/roles', body)).json()) as { data: { id: string } }).data.id;
    const managerRole = await mk({ name: 'Only users', description: '', permissions: ['users:manage'] });
    const strongRole = await mk({ name: 'Strong', description: '', permissions: ['settings:manage'] });
    await send('POST', '/api/v1/users', { username: 'onlyusers', email: 'onlyusers@example.com', displayName: 'Only', password: 'SuperSecret123!', roleId: managerRole });
    const login = await send('POST', '/api/v1/auth/login', { email: 'onlyusers', password: 'SuperSecret123!' }, '');
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect((await send('PATCH', '/api/v1/users/roles/admin', { permissions: [] }, cookie)).status).toBe(403);
    expect((await send('PATCH', '/api/v1/users/roles/admin', { name: 'Hacked' }, cookie)).status).toBe(403);
    expect((await send('DELETE', `/api/v1/users/roles/${strongRole}`, undefined, cookie)).status).toBe(403);
    // Super-admins still can.
    expect((await send('DELETE', `/api/v1/users/roles/${strongRole}`)).status).toBe(200);
  });

  it('A2: role assignment prevents privilege escalation and protects super-admin accounts', async () => {
    const subLogin = await send('POST', '/api/v1/auth/login', { email: 'subadmin', password: 'UserSecret123!' }, '');
    const subCookie = (subLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Admin cannot create a super-admin user -> 403
    const createSuper = await send(
      'POST',
      '/api/v1/users',
      {
        username: 'evil1',
        email: 'evil1@example.com',
        displayName: 'Evil',
        password: 'UserSecret123!',
        roleId: 'super-admin',
      },
      subCookie
    );
    expect(createSuper.status).toBe(403);

    // Admin cannot invite a super-admin user -> 403
    const inviteSuper = await send(
      'POST',
      '/api/v1/users/invite',
      { email: 'evil2@example.com', roleId: 'super-admin' },
      subCookie
    );
    expect(inviteSuper.status).toBe(403);

    // Admin CAN create an editor user -> 201
    const createEditor = await send(
      'POST',
      '/api/v1/users',
      {
        username: 'ed1',
        email: 'ed1@example.com',
        displayName: 'Ed One',
        password: 'UserSecret123!',
        roleId: 'editor',
      },
      subCookie
    );
    expect(createEditor.status).toBe(201);
    const edId = ((await createEditor.json()) as { data: { user: { id: string } } }).data.user.id;

    // Admin cannot promote ed1 to super-admin -> 403
    const promoteSuper = await send('PATCH', `/api/v1/users/${edId}`, { roleId: 'super-admin' }, subCookie);
    expect(promoteSuper.status).toBe(403);

    // Admin cannot edit/suspend/delete a super-admin user -> 403
    const usersList = (await (await send('GET', '/api/v1/users')).json()) as {
      data: { items: Array<{ id: string; roleId: string }> };
    };
    const superUser = usersList.data.items.find((u) => u.roleId === 'super-admin')!;
    expect((await send('PATCH', `/api/v1/users/${superUser.id}`, { displayName: 'Pwned' }, subCookie)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/users/${superUser.id}`, { status: 'suspended' }, subCookie)).status).toBe(403);
    expect((await send('DELETE', `/api/v1/users/${superUser.id}`, undefined, subCookie)).status).toBe(403);

    // Super-admin can still assign super-admin and edit
    const superAssign = await send('PATCH', `/api/v1/users/${edId}`, { roleId: 'super-admin' });
    expect(superAssign.status).toBe(200);
  });

  it('A3: admin cannot edit, reset the password of, suspend or delete a user whose role holds more permissions', async () => {
    const subLogin = await send('POST', '/api/v1/auth/login', { email: 'subadmin', password: 'UserSecret123!' }, '');
    const subCookie = (subLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // A role the admin does not fully hold (plugins:manage lets its users install server code).
    const role = (await (await send('POST', '/api/v1/users/roles', { name: 'Developer', permissions: ['posts:read', 'plugins:manage'] })).json()) as {
      data: { id: string };
    };
    const dev = await send('POST', '/api/v1/users', {
      username: 'dev1',
      email: 'dev1@example.com',
      displayName: 'Dev One',
      password: 'UserSecret123!',
      roleId: role.data.id,
    });
    const devId = ((await dev.json()) as { data: { user: { id: string } } }).data.user.id;

    // Taking over this account would give the admin plugins:manage.
    expect((await send('PATCH', `/api/v1/users/${devId}`, { password: 'Takeover123!' }, subCookie)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/users/${devId}`, { displayName: 'Renamed' }, subCookie)).status).toBe(403);
    expect((await send('PATCH', `/api/v1/users/${devId}`, { status: 'suspended' }, subCookie)).status).toBe(403);
    expect((await send('DELETE', `/api/v1/users/${devId}`, undefined, subCookie)).status).toBe(403);
    const stillOld = await send('POST', '/api/v1/auth/login', { email: 'dev1', password: 'UserSecret123!' }, '');
    expect(stillOld.status).toBe(200);

    // Users whose role the admin fully holds stay manageable: an editor, and another admin.
    const ed = await send('POST', '/api/v1/users', { username: 'ed2', email: 'ed2@example.com', displayName: 'Ed Two', password: 'UserSecret123!', roleId: 'editor' }, subCookie);
    const edId = ((await ed.json()) as { data: { user: { id: string } } }).data.user.id;
    expect((await send('PATCH', `/api/v1/users/${edId}`, { password: 'NewSecret123!' }, subCookie)).status).toBe(200);
    const peer = await send('POST', '/api/v1/users', { username: 'admin2', email: 'admin2@example.com', displayName: 'Admin Two', password: 'UserSecret123!', roleId: 'admin' });
    const peerId = ((await peer.json()) as { data: { user: { id: string } } }).data.user.id;
    expect((await send('PATCH', `/api/v1/users/${peerId}`, { displayName: 'Admin 2' }, subCookie)).status).toBe(200);

    // Super-admin can still manage the stronger user.
    expect((await send('PATCH', `/api/v1/users/${devId}`, { displayName: 'Dev 1' })).status).toBe(200);
  });
});
