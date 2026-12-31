/**
 * @module services/plugins/plugin-content.ts
 * @description Plugin post types, custom fields and taxonomies (Plugin Platform v2, P1-4), like
 * WordPress register_post_type / register_taxonomy: `"content"` in plugin.json, permission
 * `content:types`.
 *
 * Created through the normal schema services when the plugin is activated, so they appear in the
 * admin (Content), the REST and WordPress APIs, the theme API and the visual editor like any type.
 * Ownership is recorded in site_settings `plugin_content:<slug>`; a plugin never takes over a type
 * or taxonomy it did not create. Updates add new types, taxonomies and fields and refresh labels;
 * nothing is removed automatically (content is kept, like WordPress). Uninstall can delete them
 * together with their posts and terms when the admin chooses "delete data too".
 */

import { eq, inArray, like } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { addCustomField, deletePostType, getPostTypeBySlug, registerPostType, updatePostType, type FieldType } from '../schema/schema-service.js';

const Slug = z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/, 'Use 2-32 lowercase letters, numbers, - or _.');
const FIELD_TYPES = ['text', 'textarea', 'number', 'boolean', 'date', 'image', 'select', 'multiselect', 'media', 'json'] as const;

const ContentFieldSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    label: z.string().trim().min(1).max(80),
    type: z.enum(FIELD_TYPES).optional().default('text'),
    required: z.boolean().optional(),
    options: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    default: z.string().max(500).optional(),
  })
  .refine((f) => !['select', 'multiselect'].includes(f.type) || (f.options?.length ?? 0) > 0, 'Select fields need options.')
  .refine((f) => ['select', 'multiselect'].includes(f.type) || !f.options?.length, 'Only select fields have options.')
  .refine((f) => new Set(f.options ?? []).size === (f.options ?? []).length, 'Field options must be unique.')
  .refine(
    (f) => f.type !== 'select' || f.default === undefined || (f.options ?? []).includes(f.default),
    'A select field default must be one of its options.'
  );

const PostTypeSchema = z.object({
  slug: Slug,
  singular: z.string().trim().min(1).max(60),
  plural: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  icon: z.string().max(40).optional(),
  hasArchive: z.boolean().optional().default(true),
  supports: z
    .object({ editor: z.boolean().optional(), thumbnail: z.boolean().optional(), excerpt: z.boolean().optional() })
    .optional()
    .default({}),
  fields: z
    .array(ContentFieldSchema)
    .max(50)
    .optional()
    .default([])
    .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Field keys must be unique.'),
});

const TaxonomySchema = z.object({
  slug: Slug,
  name: z.string().trim().min(1).max(60),
  hierarchical: z.boolean().optional().default(false),
});

export const PluginContentSchema = z.object({
  postTypes: z
    .array(PostTypeSchema)
    .max(10)
    .optional()
    .default([])
    .refine((t) => new Set(t.map((x) => x.slug)).size === t.length, 'Post type slugs must be unique.'),
  taxonomies: z
    .array(TaxonomySchema)
    .max(10)
    .optional()
    .default([])
    .refine((t) => new Set(t.map((x) => x.slug)).size === t.length, 'Taxonomy slugs must be unique.'),
});
export type PluginContent = z.infer<typeof PluginContentSchema>;

/** Never created by plugins: core types, core taxonomies and URL segments Mayo uses. */
const RESERVED = new Set(['post', 'page', 'category', 'post_tag', 'tag', 'search', 'admin', 'api', 'login', 'feed', 'uploads', 'media', 'user', 'users']);

interface Owned {
  postTypes: string[];
  taxonomies: string[];
}

export class PluginContentError extends Error {
  readonly code = 'CONTENT_CONFLICT';
  readonly httpStatus = 409;
}

const ownershipKey = (plugin: string) => `plugin_content:${plugin}`;

const OWNED_SLUG = /^[a-z][a-z0-9_-]{1,31}$/;

function cleanOwned(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  // A damaged or imported record must not claim core types: "delete data" would
  // otherwise delete the post type (and its posts) or taxonomy it names.
  return [...new Set(value.filter((x): x is string => typeof x === 'string' && OWNED_SLUG.test(x) && !RESERVED.has(x)))];
}

export async function ownedPluginContent(db: MayoDB, plugin: string): Promise<Owned> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, ownershipKey(plugin))));
  try {
    const v = JSON.parse(row?.value ?? '{}') as Partial<Owned>;
    return { postTypes: cleanOwned(v.postTypes), taxonomies: cleanOwned(v.taxonomies) };
  } catch {
    return { postTypes: [], taxonomies: [] };
  }
}

async function saveOwned(db: MayoDB, plugin: string, owned: Owned): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const key = ownershipKey(plugin);
  if (owned.postTypes.length === 0 && owned.taxonomies.length === 0) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
    return;
  }
  const value = JSON.stringify(owned);
  const now = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: now }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: now } })
  );
}

/**
 * Creates the plugin's post types (with fields) and taxonomies, adds new fields and refreshes
 * labels of ones it owns. Checks every slug first, so a conflict changes nothing.
 */
export async function syncPluginContent(db: MayoDB, plugin: string, content: PluginContent | undefined): Promise<{ created: string[] }> {
  const { customPostTypes, taxonomies } = schemaFor(db);
  const wanted = content ?? { postTypes: [], taxonomies: [] };
  const owned = await ownedPluginContent(db, plugin);
  const conflicts: string[] = [];
  for (const t of wanted.postTypes) {
    if (RESERVED.has(t.slug)) conflicts.push(`post type "${t.slug}" is reserved`);
    else if (!owned.postTypes.includes(t.slug) && (await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.slug, t.slug))))) {
      conflicts.push(`post type "${t.slug}" already exists`);
    }
  }
  for (const t of wanted.taxonomies) {
    if (RESERVED.has(t.slug)) conflicts.push(`taxonomy "${t.slug}" is reserved`);
    else if (!owned.taxonomies.includes(t.slug) && (await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, t.slug))))) {
      conflicts.push(`taxonomy "${t.slug}" already exists`);
    }
  }
  if (conflicts.length > 0) throw new PluginContentError(`Cannot add plugin content: ${conflicts.join('; ')}.`);

  const created: string[] = [];
  // Record ownership as each type/taxonomy is created: a failure part-way (a
  // field that will not save) must not leave a type the retry calls taken.
  const recorded: Owned = { postTypes: [...owned.postTypes], taxonomies: [...owned.taxonomies] };
  const record = async (kind: 'postTypes' | 'taxonomies', slug: string) => {
    if (!recorded[kind].includes(slug)) recorded[kind].push(slug);
    await saveOwned(db, plugin, recorded);
  };
  for (const t of wanted.postTypes) {
    let type = await getPostTypeBySlug(db, t.slug);
    const labels = {
      singularName: t.singular,
      pluralName: t.plural,
      description: t.description ?? null,
      icon: t.icon ?? 'file-text',
      hasArchive: t.hasArchive,
      supportsEditor: t.supports.editor ?? true,
      supportsThumbnail: t.supports.thumbnail ?? true,
      supportsExcerpt: t.supports.excerpt ?? true,
    };
    if (!type) {
      type = await registerPostType(db, { slug: t.slug, ...labels, description: labels.description ?? undefined, supportsCustomFields: true });
      created.push(`post type ${t.slug}`);
      await record('postTypes', t.slug);
    } else {
      type = await updatePostType(db, type.id, labels);
    }
    const have = new Set(type.fields.map((f) => f.fieldKey));
    for (const f of t.fields) {
      if (have.has(f.key)) continue;
      await addCustomField(db, type.id, {
        fieldKey: f.key,
        fieldLabel: f.label,
        fieldType: f.type as FieldType,
        isRequired: f.required ?? false,
        options: f.options,
        defaultValue: f.default,
      });
    }
  }
  for (const t of wanted.taxonomies) {
    const existing = await execGet(db.select().from(taxonomies).where(eq(taxonomies.slug, t.slug)));
    if (existing) {
      await execRun(db.update(taxonomies).set({ name: t.name, hierarchical: t.hierarchical }).where(eq(taxonomies.slug, t.slug)));
    } else {
      await execRun(db.insert(taxonomies).values({ id: randomUUID(), slug: t.slug, name: t.name, hierarchical: t.hierarchical, createdAt: new Date().toISOString() }));
      created.push(`taxonomy ${t.slug}`);
      await record('taxonomies', t.slug);
    }
  }
  await saveOwned(db, plugin, {
    postTypes: [...new Set([...owned.postTypes, ...wanted.postTypes.map((t) => t.slug)])],
    taxonomies: [...new Set([...owned.taxonomies, ...wanted.taxonomies.map((t) => t.slug)])],
  });
  return { created };
}

/** For "delete the plugin and its data": its post types (with their posts) and taxonomies (with terms). */
export async function deletePluginContent(db: MayoDB, plugin: string): Promise<string[]> {
  const { taxonomies } = schemaFor(db);
  const owned = await ownedPluginContent(db, plugin);
  const deleted: string[] = [];
  for (const slug of owned.postTypes) {
    const type = await getPostTypeBySlug(db, slug);
    if (type) {
      await deletePostType(db, type.id);
      deleted.push(`post type ${slug}`);
    }
  }
  if (owned.taxonomies.length > 0) {
    const rows = await execAll(db.select({ slug: taxonomies.slug }).from(taxonomies).where(inArray(taxonomies.slug, owned.taxonomies)));
    await execRun(db.delete(taxonomies).where(inArray(taxonomies.slug, owned.taxonomies)));
    deleted.push(...rows.map((r) => `taxonomy ${r.slug}`));
  }
  await saveOwned(db, plugin, { postTypes: [], taxonomies: [] });
  return deleted;
}

/** The plugin that owns this post type, or null (admin-made types and post/page). */
export async function postTypeOwner(db: MayoDB, slug: string): Promise<string | null> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(like(siteSettings.key, 'plugin_content:%')));
  for (const row of rows) {
    if (!row.key.startsWith('plugin_content:')) continue;
    try {
      const owned = JSON.parse(row.value) as Partial<Owned>;
      if (cleanOwned(owned.postTypes).includes(slug)) return row.key.slice('plugin_content:'.length);
    } catch {
      // Ignore a damaged entry.
    }
  }
  return null;
}
