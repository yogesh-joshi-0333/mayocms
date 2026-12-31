/** Admin-side copies of the Model Builder types (server: services/schema/model-ddl.ts). */
export type ModelFieldType =
  | 'text' | 'richtext' | 'number' | 'decimal' | 'boolean' | 'datetime' | 'date' | 'select' | 'multiselect' | 'media'
  | 'json' | 'slug' | 'email' | 'url' | 'belongsTo' | 'manyToMany' | 'computed' | 'repeater';

/** Plain names of the field types, the common ones first. */
export const FIELD_TYPE_GROUPS: Array<{ label: string; types: Array<[ModelFieldType, string]> }> = [
  {
    label: 'Common',
    types: [
      ['text', 'Text'],
      ['richtext', 'Text with formatting'],
      ['number', 'Number'],
      ['decimal', 'Exact decimal (prices)'],
      ['boolean', 'Yes or no'],
      ['datetime', 'Date and time'],
      ['date', 'Date'],
      ['select', 'Choice from a list'],
      ['multiselect', 'Choices from a list'],
      ['media', 'Picture or file'],
      ['email', 'Email address'],
      ['url', 'Web address'],
    ],
  },
  {
    label: 'Advanced',
    types: [
      ['slug', 'Page address (slug)'],
      ['belongsTo', 'Link to one record'],
      ['manyToMany', 'Links to several records'],
      ['computed', 'Calculated from other fields'],
      ['repeater', 'Repeating rows'],
      ['json', 'Raw data (JSON)'],
    ],
  },
];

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
  optionLabels?: Record<string, string>;
  target?: string;
  onDelete?: 'set-null' | 'cascade' | 'restrict';
  access?: 'public' | 'private';
  subFields?: Array<{ name: string; label: string; type: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'url' | 'email'; required?: boolean; options?: string[]; optionLabels?: Record<string, string> }>;
  /** Computed fields: expression over the record's own fields (read only, not stored). */
  expression?: string;
  /** Value a new record gets when the field is left out. */
  default?: unknown;
  /** Short help text shown next to the field. */
  help?: string;
  /** A plain (non-unique) database index on this field. */
  index?: boolean;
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
