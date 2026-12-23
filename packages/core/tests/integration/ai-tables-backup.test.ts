import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { getAiPolicy, listAudit, recordAudit, setAiPolicy } from '../../src/server/services/ai/ai-gateway.js';
import { AI_TABLES, ensureAiTables } from '../../src/server/services/ai/tables.js';
import { createLogicalBackup, restoreLogicalBackup } from '../../src/server/services/db/logical-backup.js';
import { BOOKKEEPING_TABLES } from '../../src/server/services/db/db-switch.js';

// Scan A15: AI settings, proposals and the AI audit log live in tables created on first use
// (not migrations), so the database tools must list them or a switch/backup silently drops them.
describe('AI tables in logical backups and db:switch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mayo-ai-backup-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('db:switch and restore copy every AI table', () => {
    for (const table of AI_TABLES) expect(BOOKKEEPING_TABLES).toContain(table);
  });

  it('a logical backup keeps the AI policy, proposals and audit log, and a restore brings them back', async () => {
    const source = createDatabase(join(dir, 'source.db'));
    const target = createDatabase(join(dir, 'target.db'));
    try {
      runMigrations(source.db);
      runMigrations(target.db);
      await setAiPolicy(source, { site: 'direct', roles: { editor: 'read' } });
      await recordAudit(source, { user: { id: 'u1', username: 'admin' }, via: 'mcp', tool: 'list_posts', outcome: 'ok' });
      const sql = await ensureAiTables(source);
      await sql.run(
        "INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, via, created_at) VALUES ('p1', 'update_post', '{}', 'post:1', '{}', 'h', 'pending', 'u1', 'mcp', '2026-12-23T00:00:00.000Z')"
      );

      const backupsDir = join(dir, 'backups');
      const { fileName } = await createLogicalBackup(source, { backupsDir });
      const { tables } = await restoreLogicalBackup(target, { fileName, backupsDir });
      expect(tables).toMatchObject({ mayo_ai_settings: 1, mayo_ai_proposals: 1, mayo_ai_audit: 1 });

      expect(await getAiPolicy(target)).toEqual({ site: 'direct', roles: { editor: 'read' } });
      expect((await listAudit(target)).items.map((e) => e.tool)).toEqual(['list_posts']);
      const [proposal] = await (await ensureAiTables(target)).all("SELECT id, status FROM mayo_ai_proposals");
      expect(proposal).toEqual({ id: 'p1', status: 'pending' });
    } finally {
      await source.close();
      await target.close();
    }
  });

  it('restoring a backup made before the AI tables were copied keeps the site\'s AI data', async () => {
    const site = createDatabase(join(dir, 'site.db'));
    try {
      runMigrations(site.db);
      const backupsDir = join(dir, 'old-backups');
      const { fileName } = await createLogicalBackup(site, { backupsDir });
      // Rewrite it as an older Mayo wrote it: no AI tables in the data or the row counts.
      const path = join(backupsDir, fileName);
      const lines = gunzipSync(readFileSync(path)).toString('utf8').trim().split('\n');
      const end = JSON.parse(lines.pop()!) as { end: true; tables: Record<string, number>; sha256: string };
      const kept = lines.filter((l) => !AI_TABLES.includes(String((JSON.parse(l) as { table?: string }).table)));
      for (const t of AI_TABLES) delete end.tables[t];
      const body = kept.map((l) => `${l}\n`).join('');
      end.sha256 = createHash('sha256').update(body).digest('hex');
      writeFileSync(path, gzipSync(`${body}${JSON.stringify(end)}\n`));

      await setAiPolicy(site, { site: 'read', roles: {} });
      await restoreLogicalBackup(site, { fileName, backupsDir });
      expect(await getAiPolicy(site)).toEqual({ site: 'read', roles: {} });
    } finally {
      await site.close();
    }
  });
});
