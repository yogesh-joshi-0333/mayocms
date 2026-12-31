/**
 * @module services/plugins/plugin-migrations.ts
 * @description Declarative plugin migration steps (task 135b). A plugin lists
 * steps in plugin.json `migrations[]`; on activation Mayo runs each pending
 * step, in manifest order, through the plugin's own sandboxed
 * `migrate(ctx, { stepId, version, previousVersion })` export — the same
 * consent and permissions as activation, no new capability and no raw SQL —
 * and records it in `plugin_migrations` only after it succeeds, so a step
 * runs once and a failed step is retried on the next activation.
 *
 * Defaults are the safe ones: a step marked `destructive` refuses activation
 * until the admin confirms it by name (`confirmMigrations`), an applied step
 * whose declaration later changes (description/destructive flag) is drift and
 * refuses activation instead of silently re-running, and deleting a plugin
 * with its data kept keeps the ledger so a reinstall does not re-run steps
 * against the data that stayed.
 */

import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { MayoDB, schemaFor } from '../../db/client.js';

import { execAll, execRun } from '../../db/async-adapter.js';
import { PluginManifest, PluginError } from './plugin-loader.js';

export type PluginMigrationStep = NonNullable<PluginManifest['migrations']>[number];

export interface PluginMigrationState {
  declared: Array<{ id: string; description: string | null; destructive: boolean; applied: boolean; appliedAt: string | null }>;
  pending: PluginMigrationStep[];
  pendingDestructive: PluginMigrationStep[];
}

/** Fingerprint of a step declaration; changing it after the step ran is drift. */
export function migrationStepChecksum(slug: string, step: PluginMigrationStep): string {
  return createHash('sha256')
    .update(JSON.stringify({ slug, id: step.id, description: step.description ?? null, destructive: step.destructive ?? false }))
    .digest('hex');
}

interface LedgerRow {
  stepId: string;
  checksum: string;
  appliedAt: string;
}

async function ledgerRows(db: MayoDB, slug: string): Promise<LedgerRow[]> {
  const { pluginMigrations } = schemaFor(db);
  return execAll<LedgerRow>(
    db
      .select({ stepId: pluginMigrations.stepId, checksum: pluginMigrations.checksum, appliedAt: pluginMigrations.appliedAt })
      .from(pluginMigrations)
      .where(eq(pluginMigrations.pluginSlug, slug))
  );
}

/** Declared steps with their applied state; throws PLUGIN_MIGRATION_DRIFT on a changed applied step. */
export async function pluginMigrationState(db: MayoDB, manifest: PluginManifest): Promise<PluginMigrationState> {
  const steps = manifest.migrations ?? [];
  const rows = new Map((await ledgerRows(db, manifest.slug)).map((r) => [r.stepId, r]));
  const declared = steps.map((step) => {
    const row = rows.get(step.id);
    if (row && row.checksum !== migrationStepChecksum(manifest.slug, step)) {
      throw new PluginError(
        'PLUGIN_MIGRATION_DRIFT',
        `Plugin '${manifest.slug}' changed migration step '${step.id}' after it already ran. ` +
          'Applied steps are never re-run or edited: add a new step with a new id instead.',
        409
      );
    }
    return {
      id: step.id,
      description: step.description ?? null,
      destructive: step.destructive ?? false,
      applied: Boolean(row),
      appliedAt: row?.appliedAt ?? null,
    };
  });
  const pending = steps.filter((s) => !rows.has(s.id));
  return { declared, pending, pendingDestructive: pending.filter((s) => s.destructive) };
}

/**
 * Refuses activation while a destructive step is pending and unconfirmed.
 * Called before the plugin runtime starts, so a refusal changes nothing.
 */
export async function assertPluginMigrationsConfirmed(
  db: MayoDB,
  manifest: PluginManifest,
  confirmed: boolean
): Promise<PluginMigrationState> {
  const state = await pluginMigrationState(db, manifest);
  if (state.pendingDestructive.length > 0 && !confirmed) {
    const names = state.pendingDestructive.map((s) => (s.description ? `${s.id} (${s.description})` : s.id)).join(', ');
    throw new PluginError(
      'PLUGIN_MIGRATION_CONFIRM_REQUIRED',
      `Plugin '${manifest.slug}' has data-migration step(s) that can delete or rewrite existing data: ${names}. ` +
        'Take a backup, then activate again with confirmMigrations to run them.',
      409
    );
  }
  return state;
}

/**
 * Runs pending steps in order through `runStep` (the sandboxed migrate export),
 * recording each only after it succeeds. Stops at the first failure and
 * returns its message; steps already recorded stay recorded, so the next
 * activation resumes where this one stopped.
 */
export async function runPluginMigrations(
  db: MayoDB,
  manifest: PluginManifest,
  runStep: (step: PluginMigrationStep) => Promise<string | null>
): Promise<{ applied: string[]; failed: string | null }> {
  const { pending } = await pluginMigrationState(db, manifest);
  const { pluginMigrations } = schemaFor(db);
  const applied: string[] = [];
  for (const step of pending) {
    const failed = await runStep(step);
    if (failed) return { applied, failed: `migration step '${step.id}': ${failed}` };
    await execRun(
      db.insert(pluginMigrations).values({
        id: randomUUID(),
        pluginSlug: manifest.slug,
        stepId: step.id,
        pluginVersion: manifest.version,
        checksum: migrationStepChecksum(manifest.slug, step),
        destructive: step.destructive ? 1 : 0,
        appliedAt: new Date().toISOString(),
      })
    );
    applied.push(step.id);
  }
  return { applied, failed: null };
}

/** Ledger rows for every plugin at once, for the plugins list. */
export async function allPluginMigrationStates(
  db: MayoDB,
  manifests: PluginManifest[]
): Promise<Map<string, PluginMigrationState['declared']>> {
  const { pluginMigrations } = schemaFor(db);
  const rows = await execAll<{ pluginSlug: string; stepId: string; appliedAt: string }>(
    db.select({ pluginSlug: pluginMigrations.pluginSlug, stepId: pluginMigrations.stepId, appliedAt: pluginMigrations.appliedAt }).from(pluginMigrations)
  );
  const bySlug = new Map<string, Map<string, string>>();
  for (const r of rows) {
    if (!bySlug.has(r.pluginSlug)) bySlug.set(r.pluginSlug, new Map());
    bySlug.get(r.pluginSlug)!.set(r.stepId, r.appliedAt);
  }
  const out = new Map<string, PluginMigrationState['declared']>();
  for (const m of manifests) {
    const applied = bySlug.get(m.slug) ?? new Map<string, string>();
    out.set(
      m.slug,
      (m.migrations ?? []).map((s) => ({
        id: s.id,
        description: s.description ?? null,
        destructive: s.destructive ?? false,
        applied: applied.has(s.id),
        appliedAt: applied.get(s.id) ?? null,
      }))
    );
  }
  return out;
}

/** Removes the ledger with the plugin's data (delete-with-data only). */
export async function deletePluginMigrations(db: MayoDB, slug: string): Promise<number> {
  const { pluginMigrations } = schemaFor(db);
  const before = (await ledgerRows(db, slug)).length;
  await execRun(db.delete(pluginMigrations).where(eq(pluginMigrations.pluginSlug, slug)));
  return before;
}
