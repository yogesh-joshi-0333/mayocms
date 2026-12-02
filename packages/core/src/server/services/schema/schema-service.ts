/**
 * @module services/schema/schema-service.ts
 * @description Service for registering, querying, updating, and deleting
 * Custom Post Types and their Custom Field Definitions.
 *
 * Related: TASK-302, FR-CPT-001, FR-CPT-002
 */

import { randomUUID } from 'node:crypto';
import { asc, count, eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import type {
  CustomFieldDefinitionRow,
  CustomPostTypeRow,
} from '../../db/schema.js';

export type FieldType = CustomFieldDefinitionRow['fieldType'];

export interface CustomPostTypeWithFields extends CustomPostTypeRow {
  fields: CustomFieldDefinitionRow[];
  /** Number of posts of this type (any status); present on list results. */
  postCount?: number;
}

export class SchemaError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  /** Extra data for the client, e.g. per-field issues or the impact of a destructive change. */
  public readonly details?: unknown;

  constructor(code: string, message: string, httpStatus: number = 400, details?: unknown) {
    super(message);
    this.name = 'SchemaError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'auth',
  'setup',
  'media',
  'schema',
  'settings',
  'users',
  'plugins',
  'forms',
]);

const BUILTIN_POST_TYPES = new Set(['post', 'page']);

export async function listPostTypes(db: MayoDB): Promise<CustomPostTypeWithFields[]> {
  const { customFieldDefinitions, customPostTypes, posts } = schemaFor(db);
  const types = await execAll(
    db
      .select()
      .from(customPostTypes)
      .orderBy(asc(customPostTypes.menuPosition), asc(customPostTypes.singularName))
  );

  const allFields = await execAll(
    db
      .select()
      .from(customFieldDefinitions)
      .orderBy(asc(customFieldDefinitions.sortOrder))
  );

  const fieldsByType = new Map<string, CustomFieldDefinitionRow[]>();
  for (const field of allFields) {
    const list = fieldsByType.get(field.postTypeId) ?? [];
    list.push(field);
    fieldsByType.set(field.postTypeId, list);
  }

  const counts = await execAll(
    db.select({ slug: posts.postTypeSlug, n: count() }).from(posts).groupBy(posts.postTypeSlug)
  );
  const countBySlug = new Map(counts.map((c) => [c.slug, Number(c.n)]));

  return types.map((t) => ({
    ...t,
    fields: fieldsByType.get(t.id) ?? [],
    postCount: countBySlug.get(t.slug) ?? 0,
  }));
}

export async function getPostTypeBySlug(
  db: MayoDB,
  slug: string
): Promise<CustomPostTypeWithFields | null> {
  const { customFieldDefinitions, customPostTypes } = schemaFor(db);
  const cpt = await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.slug, slug)));
  if (!cpt) return null;

  const fields = await execAll(
    db
      .select()
      .from(customFieldDefinitions)
      .where(eq(customFieldDefinitions.postTypeId, cpt.id))
      .orderBy(asc(customFieldDefinitions.sortOrder))
  );

  return { ...cpt, fields };
}

export async function registerPostType(
  db: MayoDB,
  input: {
    slug: string;
    singularName: string;
    pluralName: string;
    description?: string;
    icon?: string;
    hasArchive?: boolean;
    menuPosition?: number;
    supportsEditor?: boolean;
    supportsThumbnail?: boolean;
    supportsExcerpt?: boolean;
    supportsCustomFields?: boolean;
  }
): Promise<CustomPostTypeWithFields> {
  const { customPostTypes } = schemaFor(db);
  const slug = input.slug.trim().toLowerCase();
  if (RESERVED_SLUGS.has(slug)) {
    throw new SchemaError(
      'RESERVED_POST_TYPE_SLUG',
      `Slug '${slug}' is reserved by the platform.`,
      400
    );
  }

  const existing = await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.slug, slug)));
  if (existing) {
    throw new SchemaError(
      'POST_TYPE_ALREADY_EXISTS',
      `Post type '${slug}' already exists.`,
      409
    );
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  await execRun(
    db.insert(customPostTypes).values({
      id,
      slug,
      singularName: input.singularName.trim(),
      pluralName: input.pluralName.trim(),
      description: input.description?.trim() ?? null,
      icon: input.icon?.trim() || 'file-text',
      hasArchive: input.hasArchive ?? true,
      menuPosition: input.menuPosition ?? 20,
      supportsEditor: input.supportsEditor ?? true,
      supportsThumbnail: input.supportsThumbnail ?? true,
      supportsExcerpt: input.supportsExcerpt ?? true,
      supportsCustomFields: input.supportsCustomFields ?? true,
      createdAt: nowIso,
    })
  );

  return (await getPostTypeBySlug(db, slug))!;
}

export async function deletePostType(db: MayoDB, id: string): Promise<void> {
  const { customPostTypes } = schemaFor(db);
  const existing = await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.id, id)));
  if (!existing) {
    throw new SchemaError('POST_TYPE_NOT_FOUND', 'Post type not found.', 404);
  }
  if (BUILTIN_POST_TYPES.has(existing.slug)) {
    throw new SchemaError(
      'CANNOT_DELETE_BUILTIN_POST_TYPE',
      `Built-in post type '${existing.slug}' cannot be deleted.`,
      400
    );
  }

  await execRun(db.delete(customPostTypes).where(eq(customPostTypes.id, id)));
}

export async function addCustomField(
  db: MayoDB,
  postTypeId: string,
  input: {
    fieldKey: string;
    fieldLabel: string;
    fieldType: FieldType;
    isRequired?: boolean;
    options?: string[];
    defaultValue?: string;
    sortOrder?: number;
  }
): Promise<CustomFieldDefinitionRow> {
  const { customFieldDefinitions, customPostTypes } = schemaFor(db);
  const cpt = await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.id, postTypeId)));
  if (!cpt) {
    throw new SchemaError('POST_TYPE_NOT_FOUND', 'Post type not found.', 404);
  }

  const existingFields = await execAll(
    db
      .select()
      .from(customFieldDefinitions)
      .where(eq(customFieldDefinitions.postTypeId, postTypeId))
  );

  if (existingFields.some((f) => f.fieldKey === input.fieldKey)) {
    throw new SchemaError(
      'FIELD_KEY_ALREADY_EXISTS',
      `Field key '${input.fieldKey}' already exists on this post type.`,
      409
    );
  }

  const id = randomUUID();
  const optionsJson =
    ['select', 'multiselect', 'relation', 'repeater'].includes(input.fieldType) &&
    input.options
      ? JSON.stringify(input.options)
      : null;

  await execRun(
    db.insert(customFieldDefinitions).values({
      id,
      postTypeId,
      fieldKey: input.fieldKey.trim(),
      fieldLabel: input.fieldLabel.trim(),
      fieldType: input.fieldType,
      isRequired: input.isRequired ?? false,
      optionsJson,
      defaultValue: input.defaultValue ?? null,
      sortOrder: input.sortOrder ?? existingFields.length,
    })
  );

  return (await execGet(
    db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, id))
  ))!;
}

export async function deleteCustomField(db: MayoDB, fieldId: string): Promise<void> {
  const { customFieldDefinitions } = schemaFor(db);
  const existing = await execGet(
    db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, fieldId))
  );
  if (!existing) {
    throw new SchemaError('FIELD_NOT_FOUND', 'Custom field definition not found.', 404);
  }
  await execRun(db.delete(customFieldDefinitions).where(eq(customFieldDefinitions.id, fieldId)));
}

export type PostTypeUpdate = Partial<{
  singularName: string;
  pluralName: string;
  description: string | null;
  icon: string;
  hasArchive: boolean;
  menuPosition: number;
  supportsEditor: boolean;
  supportsThumbnail: boolean;
  supportsExcerpt: boolean;
  supportsCustomFields: boolean;
}>;

/** Updates a post type's settings. The slug never changes because content and URLs depend on it. */
export async function updatePostType(db: MayoDB, id: string, patch: PostTypeUpdate): Promise<CustomPostTypeWithFields> {
  const { customPostTypes } = schemaFor(db);
  const existing = await execGet(db.select().from(customPostTypes).where(eq(customPostTypes.id, id)));
  if (!existing) throw new SchemaError('POST_TYPE_NOT_FOUND', 'Post type not found.', 404);
  if (Object.keys(patch).length > 0) {
    await execRun(db.update(customPostTypes).set(patch).where(eq(customPostTypes.id, id)));
  }
  return (await getPostTypeBySlug(db, existing.slug))!;
}

/**
 * Updates a field's label, required flag, options or default. Key and type stay fixed:
 * changing them would orphan or invalidate values already saved on posts.
 */
export async function updateCustomField(
  db: MayoDB,
  fieldId: string,
  patch: Partial<{ fieldLabel: string; isRequired: boolean; options: string[]; defaultValue: string | null }>
): Promise<CustomFieldDefinitionRow> {
  const { customFieldDefinitions } = schemaFor(db);
  const existing = await execGet(db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, fieldId)));
  if (!existing) throw new SchemaError('FIELD_NOT_FOUND', 'Custom field definition not found.', 404);
  const { options, ...rest } = patch;
  const set: Partial<CustomFieldDefinitionRow> = { ...rest };
  if (options) set.optionsJson = JSON.stringify(options);
  if (Object.keys(set).length > 0) {
    await execRun(db.update(customFieldDefinitions).set(set).where(eq(customFieldDefinitions.id, fieldId)));
  }
  return (await execGet(db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.id, fieldId))))!;
}

/** Sets the field order of a post type. `fieldIds` must list exactly that post type's fields. */
export async function reorderCustomFields(db: MayoDB, postTypeId: string, fieldIds: string[]): Promise<void> {
  const { customFieldDefinitions } = schemaFor(db);
  const fields = await execAll(db.select().from(customFieldDefinitions).where(eq(customFieldDefinitions.postTypeId, postTypeId)));
  const known = new Set(fields.map((f) => f.id));
  if (fieldIds.length !== known.size || new Set(fieldIds).size !== known.size || !fieldIds.every((id) => known.has(id))) {
    throw new SchemaError('INVALID_FIELD_ORDER', 'The order must list every field of this post type exactly once.', 400);
  }
  for (const [i, id] of fieldIds.entries()) {
    await execRun(db.update(customFieldDefinitions).set({ sortOrder: i }).where(eq(customFieldDefinitions.id, id)));
  }
}
