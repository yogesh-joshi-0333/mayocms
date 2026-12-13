/** Admin-side copies of the Model Builder types (server: services/schema/model-ddl.ts). */
export const MODEL_FIELD_TYPES = [
  'text',
  'richtext',
  'number',
  'decimal',
  'boolean',
  'datetime',
  'select',
  'media',
  'json',
  'slug',
  'email',
  'url',
  'belongsTo',
  'manyToMany',
  'computed',
] as const;
export type ModelFieldType = (typeof MODEL_FIELD_TYPES)[number];

export interface ModelField {
  id: string;
  name: string;
  label: string;
  type: ModelFieldType;
  required?: boolean;
  unique?: boolean;
  min?: number;
  max?: number;
  pattern?: string;
  options?: string[];
  target?: string;
  /** Computed fields: expression over the record's own fields (read only, not stored). */
  expression?: string;
}

export interface ModelDefinition {
  slug: string;
  label: string;
  publicRead: boolean;
  /** Records have a built-in draft/published `status`. */
  publishable?: boolean;
  ownerOnly?: boolean;
  /** Set for code-owned models from the site's models/ folder (read-only here). */
  file?: string;
  fields: ModelField[];
}

/** A model as `GET /api/v1/models` returns it for the signed-in user. */
export interface AccessibleModel extends ModelDefinition {
  can: { create: boolean; update: boolean; delete: boolean; publish: boolean };
}
