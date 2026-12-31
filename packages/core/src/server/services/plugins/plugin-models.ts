/**
 * @module services/plugins/plugin-models.ts
 * @description Plugin models (Plugin Platform v2, P1-5): `"models": [...]` in plugin.json, in the
 * Model Builder format. Each becomes a real table through the normal Model Builder path (same
 * validation, DDL, audit row, permissions, safe-change rules), named `<plugin>_<model>` (dashes in
 * the plugin slug become underscores), and owned by the plugin (`file: "plugin:<slug>"`), so the
 * admin and the `models/` folder cannot change it. Needs the `models:own` permission.
 *
 * Synced when the plugin is activated: new models and fields are created; changes that can lose
 * data (a field or model removed or renamed) wait until the admin confirms (a backup is taken first).
 * Deactivating keeps the tables and records.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { SchemaError } from '../schema/schema-service.js';
import {
  createModel,
  deleteModel,
  isValidIdentifier,
  listModels,
  ModelInputSchema,
  updateModel,
  type ModelDefinition,
  type ModelInput,
} from '../schema/model-service.js';
import { canonical, withStoredIds } from '../schema/model-files.js';

export const MAX_PLUGIN_MODELS = 20;

export class PluginModelError extends Error {
  constructor(
    public readonly code: 'INVALID_PLUGIN_MODELS' | 'DATA_CHANGE_CONFIRMATION' | 'PLUGIN_MODELS_FAILED',
    message: string,
    public readonly httpStatus: number,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'PluginModelError';
  }
}

export const pluginOwner = (pluginSlug: string) => `plugin:${pluginSlug}`;

/** Real model slug of a plugin model: `mayo-shop` + `order` → `mayo_shop_order`. */
export function pluginModelSlug(pluginSlug: string, name: string): string {
  return `${pluginSlug.replace(/-/g, '_')}_${name}`;
}

/**
 * Turns the manifest's models (short names, relations between them by short name) into Model
 * Builder inputs with full slugs. Throws PluginModelError listing every problem.
 */
export function pluginModelInputs(pluginSlug: string, models: unknown): ModelInput[] {
  if (models === undefined) return [];
  if (!Array.isArray(models) || models.length > MAX_PLUGIN_MODELS) {
    throw new PluginModelError('INVALID_PLUGIN_MODELS', `"models" must be a list of at most ${MAX_PLUGIN_MODELS} models.`, 400);
  }
  const names = models.map((m) => (m && typeof m === 'object' && !Array.isArray(m) ? (m as { slug?: unknown }).slug : undefined));
  const own = new Set(names.filter((n): n is string => typeof n === 'string'));
  const problems: string[] = [];
  if (own.size !== names.filter((n) => typeof n === 'string').length) problems.push('Model slugs must be unique.');
  const out: ModelInput[] = [];
  models.forEach((raw, i) => {
    const name = names[i];
    if (!raw || typeof raw !== 'object' || typeof name !== 'string') {
      problems.push(`models[${i}]: needs a slug.`);
      return;
    }
    const slug = pluginModelSlug(pluginSlug, name);
    if (!isValidIdentifier(name) || !isValidIdentifier(slug)) {
      problems.push(`Model "${name}": the table name "${slug}" must be lowercase letters, numbers and single underscores, at most 24 characters.`);
      return;
    }
    const input = raw as ModelInput;
    const fields = Array.isArray(input.fields)
      ? input.fields.map((f) => {
          if (!f || typeof f !== 'object' || Array.isArray(f)) return f;
          const field = f as ModelInput['fields'][number];
          // Declaration parts that belong to another field type are refused, not silently kept:
          // they would be stored in the definition and read back as if they meant something.
          if (field.options !== undefined) {
            if (field.type !== 'select' && field.type !== 'multiselect') {
              problems.push(`Model "${name}", field "${String(field.name)}": only select and multiselect fields have options.`);
            } else if (Array.isArray(field.options) && new Set(field.options.map((o) => (typeof o === 'string' ? o.trim() : o))).size !== field.options.length) {
              problems.push(`Model "${name}", field "${String(field.name)}": options must be unique.`);
            }
          }
          if (field.target === undefined) return f;
          if (field.type !== 'belongsTo' && field.type !== 'manyToMany') {
            problems.push(`Model "${name}", field "${String(field.name)}": only relation fields have a target.`);
            return f;
          }
          // Relations may only point to this plugin's own models.
          if (typeof field.target === 'string' && own.has(field.target)) return { ...f, target: pluginModelSlug(pluginSlug, field.target) };
          problems.push(`Model "${name}", field "${String(field.name)}": relations can only target this plugin's own models.`);
          return f;
        })
      : input.fields;
    const next = { ...input, slug, fields } as ModelInput;
    const parsed = ModelInputSchema.safeParse(next);
    if (!parsed.success) {
      problems.push(`Model "${name}": ${parsed.error.issues.map((x) => x.message).join('; ')}`);
      return;
    }
    // The parsed definition (trimmed labels, defaults filled), never the raw manifest object.
    // Field ids are core-assigned and kept by name on sync, so a manifest cannot claim one.
    out.push({ ...parsed.data, fields: parsed.data.fields.map(({ id: _id, ...field }) => field) } as ModelInput);
  });
  if (new Set(out.map((m) => m.slug)).size !== out.length) problems.push('Model slugs must be unique.');
  if (problems.length > 0) {
    throw new PluginModelError('INVALID_PLUGIN_MODELS', `Invalid plugin models: ${problems.join(' ')}`, 400, problems);
  }
  return out;
}

export interface PluginModelSyncResult {
  applied: string[];
}

/**
 * Creates or updates the plugin's models. With `confirm`, changes that can lose data are applied
 * (backup first) and models the plugin no longer declares are deleted; without it they throw
 * DATA_CHANGE_CONFIRMATION listing the impact, and nothing destructive happens.
 */
export async function syncPluginModels(
  conn: DatabaseConnection,
  pluginSlug: string,
  inputs: ModelInput[],
  opts: { confirm?: boolean } = {}
): Promise<PluginModelSyncResult> {
  const owner = pluginOwner(pluginSlug);
  if (!Array.isArray(inputs) || new Set(inputs.map((m) => m?.slug)).size !== inputs.length) {
    throw new PluginModelError('INVALID_PLUGIN_MODELS', 'Plugin models must be a list with unique slugs.', 400);
  }
  const applied: string[] = [];
  const pending: string[] = [];
  const asPending = (slug: string, err: unknown): boolean => {
    if (!(err instanceof SchemaError) || err.code !== 'CONFIRMATION_REQUIRED') return false;
    const impact = (err.details as { impact?: Array<{ description: string; rowsAffected: number }> } | undefined)?.impact ?? [];
    pending.push(...(impact.length ? impact.map((i) => `${slug}: ${i.description} (${i.rowsAffected} rows)`) : [`${slug}: ${err.message}`]));
    return true;
  };
  const fail = (slug: string, err: unknown): never => {
    const issues = err instanceof SchemaError && Array.isArray(err.details) ? ` ${(err.details as Array<{ message: string }>).map((d) => d.message).join('; ')}` : '';
    throw new PluginModelError('PLUGIN_MODELS_FAILED', `Model "${slug}": ${err instanceof Error ? err.message : String(err)}${issues}`, 409);
  };

  // Relations need their target first: retry those while each pass makes progress.
  let todo = inputs;
  while (todo.length > 0) {
    const stored = new Map((await listModels(conn)).map((m) => [m.slug, m]));
    const retry: Array<{ input: ModelInput; err: unknown }> = [];
    for (const input of todo) {
      const slug = input.slug;
      const prev = stored.get(slug);
      try {
        if (prev && prev.file !== owner) {
          throw new SchemaError('CODE_OWNED', prev.file ? `It is already defined by ${prev.file}.` : 'A model with this name already exists in the admin.', 409);
        }
        const next = withStoredIds(input, prev);
        if (!prev) {
          await createModel(conn, next, { actor: owner, file: owner });
          applied.push(slug);
          continue;
        }
        const { file: _file, ...current } = prev;
        const parsed = ModelInputSchema.safeParse(next);
        if (parsed.success && canonical(parsed.data) === canonical(current)) continue;
        await updateModel(conn, slug, next, { confirm: opts.confirm, actor: owner, file: owner });
        applied.push(slug);
      } catch (err) {
        if (err instanceof SchemaError && /unknown model/.test(err.message)) retry.push({ input, err });
        else if (!asPending(slug, err)) fail(slug, err);
      }
    }
    if (retry.length === 0) break;
    if (retry.length === todo.length) fail(retry[0]!.input.slug, retry[0]!.err);
    todo = retry.map((r) => r.input);
  }

  // Models this plugin no longer declares: deleted (with their records) only when confirmed.
  const declared = new Set(inputs.map((m) => m.slug));
  const gone = (await listModels(conn)).filter((m: ModelDefinition) => m.file === owner && !declared.has(m.slug));
  for (const m of gone) {
    if (!opts.confirm) {
      pending.push(`${m.slug}: delete the model and all its records (the plugin no longer declares it)`);
      continue;
    }
    try {
      await deleteModel(conn, m.slug, { confirm: true, actor: owner, file: owner });
      applied.push(m.slug);
    } catch (err) {
      fail(m.slug, err);
    }
  }

  if (pending.length > 0) {
    throw new PluginModelError(
      'DATA_CHANGE_CONFIRMATION',
      `This plugin version changes its data in ways that can delete records: ${pending.join('; ')}. Confirm to apply (a backup is taken first).`,
      409,
      { pending }
    );
  }
  return { applied };
}

/** The plugin's own model slug for a short name, or null when it does not declare it. */
export function ownModelSlug(pluginSlug: string, declared: ModelInput[], name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const slug = pluginModelSlug(pluginSlug, name);
  return declared.some((m) => m.slug === slug) ? slug : null;
}

/** Slugs of the models this plugin owns in the database (also after its files are gone). */
export async function ownedPluginModels(conn: DatabaseConnection, pluginSlug: string): Promise<string[]> {
  const owner = pluginOwner(pluginSlug);
  return (await listModels(conn)).filter((m) => m.file === owner).map((m) => m.slug);
}

/**
 * Deletes every model (table and records) the plugin owns, for "delete the plugin and its data".
 * Each deletion takes a full backup first (Model Builder's confirmed-change path). Models that are
 * relation targets of other owned models are deleted after them.
 */
export async function deletePluginModels(conn: DatabaseConnection, pluginSlug: string): Promise<string[]> {
  const owner = pluginOwner(pluginSlug);
  const deleted: string[] = [];
  for (let guard = 0; ; guard++) {
    if (guard > 1000) throw new PluginModelError('PLUGIN_MODELS_FAILED', 'Could not delete the plugin models: too many, or a deletion did not take.', 409);
    const owned = (await listModels(conn)).filter((m) => m.file === owner);
    if (owned.length === 0) return deleted;
    const targets = new Set(owned.flatMap((m) => m.fields.filter((f) => f.target && f.target !== m.slug).map((f) => f.target!)));
    const next = owned.find((m) => !targets.has(m.slug)) ?? owned[0]!;
    try {
      await deleteModel(conn, next.slug, { confirm: true, actor: owner, file: owner });
    } catch (err) {
      throw new PluginModelError('PLUGIN_MODELS_FAILED', `Could not delete model "${next.slug}": ${err instanceof Error ? err.message : String(err)}`, 409);
    }
    deleted.push(next.slug);
  }
}
