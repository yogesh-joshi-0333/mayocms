/**
 * @module services/schema/schema-service.ts
 * @description Service for registering, querying, updating, and deleting
 * Custom Post Types and their Custom Field Definitions.
 *
 * Related: TASK-302, FR-CPT-001, FR-CPT-002
 */

import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import {
  customFieldDefinitions,
  customPostTypes,
  type CustomFieldDefinitionRow,
  type CustomPostTypeRow,
} from '../../db/schema.js';

export type FieldType = CustomFieldDefinitionRow['fieldType'];

export interface CustomPostTypeWithFields extends CustomPostTypeRow {
  fields: CustomFieldDefinitionRow[];
}

export class SchemaError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'SchemaError';
    this.code = code;
    this.httpStatus = httpStatus;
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

export function listPostTypes(db: MayoDB): CustomPostTypeWithFields[] {
  const types = db
    .select()
    .from(customPostTypes)
    .orderBy(asc(customPostTypes.menuPosition), asc(customPostTypes.singularName))
    .all();

  const allFields = db
    .select()
    .from(customFieldDefinitions)
    .orderBy(asc(customFieldDefinitions.sortOrder))
    .all();

  const fieldsByType = new Map<string, CustomFieldDefinitionRow[]>();
  for (const field of allFields) {
    const list = fieldsByType.get(field.postTypeId) ?? [];
    list.push(field);
    fieldsByType.set(field.postTypeId, list);
  }

  return types.map((t) => ({
    ...t,
    fields: fieldsByType.get(t.id) ?? [],
  }));
}

export function getPostTypeBySlug(
  db: MayoDB,
  slug: string
): CustomPostTypeWithFields | null {
  const cpt = db.select().from(customPostTypes).where(eq(customPostTypes.slug, slug)).get();
  if (!cpt) return null;

  const fields = db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.postTypeId, cpt.id))
    .orderBy(asc(customFieldDefinitions.sortOrder))
    .all();

  return { ...cpt, fields };
}

export function registerPostType(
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
): CustomPostTypeWithFields {
  const slug = input.slug.trim().toLowerCase();
  if (RESERVED_SLUGS.has(slug)) {
    throw new SchemaError(
      'RESERVED_POST_TYPE_SLUG',
      `Slug '${slug}' is reserved by the platform.`,
      400
    );
  }

  const existing = db.select().from(customPostTypes).where(eq(customPostTypes.slug, slug)).get();
  if (existing) {
    throw new SchemaError(
      'POST_TYPE_ALREADY_EXISTS',
      `Post type '${slug}' already exists.`,
      409
    );
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  db.insert(customPostTypes)
    .values({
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
    .run();

  return getPostTypeBySlug(db, slug)!;
}

export function deletePostType(db: MayoDB, id: string): void {
  const existing = db.select().from(customPostTypes).where(eq(customPostTypes.id, id)).get();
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

  db.delete(customPostTypes).where(eq(customPostTypes.id, id)).run();
}

export function addCustomField(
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
): CustomFieldDefinitionRow {
  const cpt = db.select().from(customPostTypes).where(eq(customPostTypes.id, postTypeId)).get();
  if (!cpt) {
    throw new SchemaError('POST_TYPE_NOT_FOUND', 'Post type not found.', 404);
  }

  const existingFields = db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.postTypeId, postTypeId))
    .all();

  if (existingFields.some((f) => f.fieldKey === input.fieldKey)) {
    throw new SchemaError(
      'FIELD_KEY_ALREADY_EXISTS',
      `Field key '${input.fieldKey}' already exists on this post type.`,
      409
    );
  }

  const id = randomUUID();
  const optionsJson =
    (input.fieldType === 'select' || input.fieldType === 'multiselect' || input.fieldType === 'relation') &&
    input.options
      ? JSON.stringify(input.options)
      : null;

  db.insert(customFieldDefinitions)
    .values({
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
    .run();

  return db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.id, id))
    .get()!;
}

export function deleteCustomField(db: MayoDB, fieldId: string): void {
  const existing = db
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.id, fieldId))
    .get();
  if (!existing) {
    throw new SchemaError('FIELD_NOT_FOUND', 'Custom field definition not found.', 404);
  }
  db.delete(customFieldDefinitions).where(eq(customFieldDefinitions.id, fieldId)).run();
}
