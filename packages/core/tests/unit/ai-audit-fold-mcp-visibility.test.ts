import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { recordAudit, listAudit as listAiAudit } from '../../src/server/services/ai/ai-gateway.js';
import { listAudit, verifyAuditLog } from '../../src/server/services/audit/audit-log-service.js';
import { mcpToolsForUser } from '../../src/server/services/ai/mcp-catalog.js';
import type { AuthenticatedUser } from '../../src/server/services/auth/auth-service.js';

// #174: AI audit folds into the global tamper-evident audit log.
// #173: MCP tools/list hides tools the caller cannot use (like resources/prompts).

let conn: DatabaseConnection | undefined;
afterEach(() => conn?.close());

const user = (roleId: string, permissions: string[]): AuthenticatedUser => ({
  id: 'u1',
  username: 'u1',
  email: 'u1@example.com',
  displayName: 'U One',
  avatarUrl: null,
  roleId,
  permissions,
});

describe('#174 AI audit fold-in', () => {
  it('writes the AI row and a chained global entry with secrets hidden', async () => {
    conn = createDatabase(':memory:');
    runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
    await recordAudit(conn, {
      user: { id: 'u1', username: 'u1' },
      via: 'mcp',
      tool: 'create_post',
      input: { title: 'Hi', apiKey: 'sk-secret-value' },
      outcome: 'proposal',
      proposalId: 'p1',
    });
    const ai = await listAiAudit(conn);
    expect(ai.items).toHaveLength(1);
    expect(ai.items[0]).toMatchObject({ tool: 'create_post', outcome: 'proposal', proposalId: 'p1' });

    const global = await listAudit(conn.db as never, { action: 'ai.*' });
    expect(global).toHaveLength(1);
    expect(global[0]).toMatchObject({ actorId: 'u1', action: 'ai.tool', targetType: 'ai_tool', targetId: 'create_post' });
    expect(global[0]!.details).toMatchObject({ actorType: 'ai', via: 'mcp', outcome: 'proposal', proposalId: 'p1' });
    expect(JSON.stringify(global[0]!.details)).not.toContain('sk-secret-value');
    expect(await verifyAuditLog(conn.db as never)).toMatchObject({ ok: true });
  });
});

describe('#173 MCP tool visibility', () => {
  it('hides tools the caller lacks permission for, keeps signed-in tools', () => {
    const names = mcpToolsForUser(user('subscriber', [])).map((t) => t.name);
    expect(names).toContain('list_posts');
    expect(names).toContain('get_post');
    expect(names).not.toContain('create_post');
    expect(names).not.toContain('update_site_settings');
    expect(names).not.toContain('create_model');
  });

  it('shows a tool when its permission is held; super-admin sees all', () => {
    const author = mcpToolsForUser(user('author', ['posts:create'])).map((t) => t.name);
    expect(author).toContain('create_post');
    expect(author).not.toContain('create_model');
    const admin = mcpToolsForUser(user('super-admin', [])).map((t) => t.name);
    expect(admin).toContain('create_model');
    expect(admin.length).toBeGreaterThan(author.length);
  });
});
