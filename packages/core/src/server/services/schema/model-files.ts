/**
 * @module services/schema/model-files.ts
 * @description Code-owned models: each `models/<name>.ts|.js|.mjs` in the site folder default-exports
 * `defineModel({...})`. `syncModelFiles` applies them through the normal Model Builder path
 * (same validation, DDL, audit row and permissions). Changes that can lose data (a field removed or
 * renamed, a model file deleted) wait for `mayo models:sync --confirm`, which takes a backup first.
 */

import { existsSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { DatabaseConnection } from '../../db/client.js';
import { importSiteModule } from '../../config/site-config.js';
import { SchemaError } from './schema-service.js';
import { createModel, deleteModel, listModels, ModelInputSchema, updateModel, type ModelDefinition, type ModelInput } from './model-service.js';

export interface ModelSyncReport {
  /** Slugs created or changed. */
  applied: string[];
  /** Destructive changes waiting for `mayo models:sync --confirm`. */
  pending: Array<{ slug: string; file: string; impact: string[] }>;
  errors: Array<{ file: string; message: string }>;
}

const EXTENSIONS = new Set(['.ts', '.js', '.mjs']);
/** Key order never matters when comparing stored and file definitions. */
export const canonical = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** Reads every model file. Paths in the result are relative to the site folder, with "/" on every OS. */
export async function loadModelFiles(siteDir: string): Promise<{ models: Array<{ file: string; input: ModelInput }>; errors: ModelSyncReport['errors'] }> {
  const dir = join(siteDir, 'models');
  const models: Array<{ file: string; input: ModelInput }> = [];
  const errors: ModelSyncReport['errors'] = [];
  if (!existsSync(dir)) return { models, errors };
  for (const name of readdirSync(dir).sort()) {
    // `.d.ts` files (generate:types writes models/mayo-models.d.ts) hold no definitions.
    if (!EXTENSIONS.has(extname(name)) || name.endsWith('.d.ts')) continue;
    const file = `models/${name}`;
    try {
      const input = (await importSiteModule(join(dir, name))).default;
      if (!input || typeof input !== 'object') throw new Error('the default export must be defineModel({ slug, label, fields }).');
      models.push({ file, input: input as ModelInput });
    } catch (err) {
      errors.push({ file, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { models, errors };
}

/** File fields usually have no `id`: they keep the stored field's id by name, so unchanged fields are not re-created. */
export function withStoredIds(input: ModelInput, prev: ModelDefinition | undefined): ModelInput {
  if (!prev) return input;
  const byName = new Map(prev.fields.map((f) => [f.name, f.id]));
  return { ...input, fields: input.fields.map((f) => (f.id || !byName.has(f.name) ? f : { ...f, id: byName.get(f.name)! })) };
}

/**
 * Applies the site's model files. Non-destructive changes are applied; destructive ones are reported
 * in `pending` unless `confirm` is set. Never throws for a bad file: problems are in `errors`.
 */
export async function syncModelFiles(conn: DatabaseConnection, siteDir: string, opts: { confirm?: boolean } = {}): Promise<ModelSyncReport> {
  const { models, errors } = await loadModelFiles(siteDir);
  const report: ModelSyncReport = { applied: [], pending: [], errors };
  const fail = (file: string, slug: string, err: unknown) => {
    if (err instanceof SchemaError && err.code === 'CONFIRMATION_REQUIRED') {
      const impact = ((err.details as { impact?: Array<{ description: string; rowsAffected: number }> } | undefined)?.impact ?? []).map(
        (i) => `${i.description} (${i.rowsAffected} rows)`
      );
      report.pending.push({ slug, file, impact });
    } else {
      const issues = err instanceof SchemaError && Array.isArray(err.details) ? ` ${(err.details as Array<{ message: string }>).map((d) => d.message).join('; ')}` : '';
      report.errors.push({ file, message: `${err instanceof Error ? err.message : String(err)}${issues}` });
    }
  };

  // Relations need their target first: retry those while each pass makes progress.
  let todo = models;
  while (todo.length > 0) {
    const stored = new Map((await listModels(conn)).map((m) => [m.slug, m]));
    const retry: Array<(typeof todo)[number] & { err: unknown }> = [];
    for (const { file, input } of todo) {
      const slug = typeof input.slug === 'string' ? input.slug : '';
      const prev = stored.get(slug);
      try {
        if (prev && !prev.file) throw new SchemaError('CODE_OWNED', `Model '${slug}' already exists in the admin. Change the file's slug, or delete the admin model first.`, 409);
        if (prev && prev.file !== file) throw new SchemaError('CODE_OWNED', `Model '${slug}' is already defined in ${prev.file}.`, 409);
        const next = withStoredIds(input, prev);
        if (!prev) {
          await createModel(conn, next, { actor: 'models/', file });
          report.applied.push(slug);
          continue;
        }
        const { file: _file, ...current } = prev;
        const parsed = ModelInputSchema.safeParse(next);
        if (parsed.success && canonical(parsed.data) === canonical(current)) continue; // unchanged
        await updateModel(conn, slug, next, { confirm: opts.confirm, actor: 'models/', file });
        report.applied.push(slug);
      } catch (err) {
        if (err instanceof SchemaError && /unknown model/.test(err.message)) retry.push({ file, input, err });
        else fail(file, slug, err);
      }
    }
    if (retry.length === 0 || retry.length === todo.length) {
      for (const r of retry) fail(r.file, String(r.input.slug), r.err);
      break;
    }
    todo = retry;
  }

  // A deleted model file deletes its model (and data) only with --confirm.
  const present = new Set(models.map((m) => m.file).concat(errors.map((e) => e.file)));
  for (const m of await listModels(conn)) {
    // Plugin-owned models (file "plugin:<slug>") are synced by their plugin, not by this folder.
    if (!m.file || m.file.startsWith('plugin:') || present.has(m.file)) continue;
    if (!opts.confirm) {
      report.pending.push({ slug: m.slug, file: m.file, impact: [`Delete model "${m.slug}" and all its records (its file is gone)`] });
      continue;
    }
    try {
      await deleteModel(conn, m.slug, { confirm: true, actor: 'models/', file: m.file });
      report.applied.push(m.slug);
    } catch (err) {
      fail(m.file, m.slug, err);
    }
  }
  return report;
}

/** One line per problem, for the startup log and the CLI. */
export function describeModelSync(report: ModelSyncReport): string[] {
  return [
    ...report.errors.map((e) => `${e.file}: ${e.message}`),
    ...report.pending.map(
      (p) => `${p.file}: model "${p.slug}" has changes that can delete data (${p.impact.join('; ')}). Not applied. Run "mayo models:sync --confirm" (a backup is taken first).`
    ),
  ];
}
