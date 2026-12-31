/**
 * @module services/schema/model-ddl.ts
 * @description Model Builder definitions, identifier rules and DDL generation (pure functions, no I/O).
 * Identifiers in generated SQL come only from names that passed `IDENTIFIER_RE` and the reserved-word
 * list; record values are never written into DDL (only the constant 'draft'/'published' of the status column).
 */

import { unsafePatternReason } from './safe-pattern.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { DatabaseDialect } from '../../db/client.js';
import { compileComputedFields, EXPRESSION_MAX_LENGTH, ExpressionError, type ExprType } from './model-expression.js';

export const MODEL_FIELD_TYPES = [
  'text',
  'richtext',
  'number',
  'decimal',
  'boolean',
  'datetime',
  'date',
  'select',
  'multiselect',
  'media',
  'json',
  'slug',
  'email',
  'url',
  'belongsTo',
  'manyToMany',
  'computed',
  'repeater',
] as const;
export type ModelFieldType = (typeof MODEL_FIELD_TYPES)[number];

export type ModelOnDelete = 'set-null' | 'cascade' | 'restrict';
export interface ModelSubField {
  name: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'url' | 'email';
  required?: boolean;
  options?: string[];
  optionLabels?: Record<string, string>;
}
export interface ModelField {
  id: string;
  name: string;
  label: string;
  type: ModelFieldType;
  required?: boolean;
  unique?: boolean;
  /** Text: length. Number/decimal: value. */
  min?: number;
  max?: number;
  pattern?: string;
  options?: string[];
  /** Display label per option value (select/multiselect); values stay stored as-is. */
  optionLabels?: Record<string, string>;
  /** Target model slug of a relation. */
  target?: string;
  /** belongsTo only: what happens to this record when the target is deleted (default set-null). */
  onDelete?: ModelOnDelete;
  /** 'private' fields are only seen/written by holders of model:<slug>:update (task 150). */
  access?: 'public' | 'private';
  /** Repeater rows: the shape of each row (stored as JSON, max 100 rows). */
  subFields?: ModelSubField[];
  /** Computed fields: the expression (model-expression.ts), evaluated on read, never stored. */
  expression?: string;
  /** Value a new record gets when the field is left out (scalar fields only; checked against the field). */
  default?: unknown;
  /** Short help text shown next to the field in the admin. */
  help?: string;
  /** A plain (non-unique) database index on this field, for fast filtering/sorting. */
  index?: boolean;
}

/** A real calendar date as `YYYY-MM-DD` (2026-02-30 is not one). */
export function isValidDateOnly(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export interface ModelDefinition {
  slug: string;
  label: string;
  /** Anyone may read records through the REST and theme APIs (no permission needed). */
  publicRead: boolean;
  /** Records have a built-in `status` column (draft | published); public reads see published ones only. */
  publishable?: boolean;
  /** Records have a built-in `owner_id`: people see and change only their own, unless they hold `model:<slug>:all`. */
  ownerOnly?: boolean;
  fields: ModelField[];
  /** Set for models defined in the site's `models/` folder (code-owned, read-only in the admin): the file's path relative to the site folder. */
  file?: string;
}

/** Lowercase letter first, then letters, digits and single underscores; no trailing or double underscore. */
export const IDENTIFIER_RE = /^[a-z](?:_?[a-z0-9])*$/;
/** Keeps `m_<model>__<field>_pkey` under PostgreSQL's 63-byte identifier limit. */
export const IDENTIFIER_MAX = 24;

const RESERVED = new Set(
  (
    'id created_at updated_at source_id target_id ' +
    'all alter and any as asc begin between by case cast check column commit constraint create cross current ' +
    'current_date current_time current_timestamp current_user database default delete desc distinct drop else ' +
    'end except exists false fetch for foreign from full grant group having in index inner insert intersect into ' +
    'is join key left like limit natural not null offset on or order outer primary references returning revoke ' +
    'right rollback row rows select session_user set some table then to transaction trigger true union unique ' +
    'update user using values view when where with'
  ).split(' ')
);

export function isValidIdentifier(name: string): boolean {
  return name.length <= IDENTIFIER_MAX && IDENTIFIER_RE.test(name) && !RESERVED.has(name);
}

const identifier = z
  .string()
  .max(IDENTIFIER_MAX, `At most ${IDENTIFIER_MAX} characters.`)
  .regex(IDENTIFIER_RE, 'Use lowercase letters, numbers and single underscores, starting with a letter.')
  .refine((n) => !RESERVED.has(n), 'This name is reserved.');

const TEXT_LIKE = new Set<ModelFieldType>(['text', 'richtext', 'slug', 'email', 'url']);
const NO_UNIQUE = new Set<ModelFieldType>(['richtext', 'json', 'boolean', 'manyToMany', 'multiselect', 'computed', 'repeater']);
const NO_INDEX = new Set<ModelFieldType>(['richtext', 'json', 'manyToMany', 'multiselect', 'computed', 'repeater']);
const NO_DEFAULT = new Set<ModelFieldType>(['json', 'media', 'belongsTo', 'manyToMany', 'computed', 'repeater']);

function validDefault(f: { type: ModelFieldType; options?: string[]; default?: unknown; min?: number; max?: number }): boolean {
  const v = f.default;
  switch (f.type) {
    case 'number': return typeof v === 'number' && Number.isFinite(v) && (f.min === undefined || v >= f.min) && (f.max === undefined || v <= f.max);
    case 'decimal': return (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d{1,18}(?:\.\d{1,12})?$/.test(v));
    case 'boolean': return typeof v === 'boolean';
    case 'date': return isValidDateOnly(v);
    case 'datetime': return typeof v === 'string' && !Number.isNaN(Date.parse(v));
    case 'select': return typeof v === 'string' && (f.options ?? []).includes(v);
    case 'multiselect': return Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === 'string' && (f.options ?? []).includes(x));
    case 'slug': return typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v);
    case 'email': return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
    case 'url': return typeof v === 'string' && /^https?:\/\/\S+$/.test(v);
    default: return typeof v === 'string';
  }
}

const FieldInputSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/).optional(),
    name: identifier,
    label: z.string().trim().min(1).max(80),
    type: z.enum(MODEL_FIELD_TYPES),
    required: z.boolean().optional(),
    unique: z.boolean().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    pattern: z.string().min(1).max(200).optional(),
    options: z.array(z.string().trim().min(1).max(100)).min(1).max(100).optional(),
    optionLabels: z.record(z.string().min(1).max(100), z.string().trim().min(1).max(100)).optional(),
    target: identifier.optional(),
    onDelete: z.enum(['set-null', 'cascade', 'restrict']).optional(),
    access: z.enum(['public', 'private']).optional(),
    subFields: z.array(z.object({
      name: identifier,
      label: z.string().trim().min(1).max(80),
      type: z.enum(['text', 'number', 'boolean', 'date', 'select', 'url', 'email']),
      required: z.boolean().optional(),
      options: z.array(z.string().trim().min(1).max(100)).min(1).max(100).optional(),
      optionLabels: z.record(z.string().min(1).max(100), z.string().trim().min(1).max(100)).optional(),
    }).strict()).min(1).max(20).optional(),
    default: z.unknown().optional(),
    help: z.string().trim().max(300).optional(),
    index: z.boolean().optional(),
    expression: z.string().max(EXPRESSION_MAX_LENGTH, `Expressions are at most ${EXPRESSION_MAX_LENGTH} characters.`).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message, path: [f.name] });
    if (f.type === 'computed') {
      if (!f.expression?.trim()) issue(`Computed field "${f.name}" needs an expression.`);
      const extra = (['required', 'unique', 'min', 'max', 'pattern', 'options', 'optionLabels', 'target', 'onDelete', 'default', 'index', 'subFields'] as const).filter((k) => f[k] !== undefined && f[k] !== false);
      if (extra.length > 0) issue(`Computed field "${f.name}" cannot have ${extra.join(', ')}.`);
      return;
    }
    if (f.expression !== undefined) issue(`Only computed fields have an expression ("${f.name}").`);
    if ((f.type === 'select' || f.type === 'multiselect') && !f.options?.length) issue(`Field "${f.name}" needs options.`);
    if (f.optionLabels) {
      if (f.type !== 'select' && f.type !== 'multiselect') issue(`Only select fields can have option labels ("${f.name}").`);
      else for (const k of Object.keys(f.optionLabels)) if (!f.options?.includes(k)) issue(`Option label "${k}" is not an option of "${f.name}".`);
    }
    if (f.onDelete !== undefined && f.type !== 'belongsTo') issue(`Only belongsTo fields can have onDelete ("${f.name}").`);
    if (f.type === 'repeater') {
      if (!f.subFields?.length) issue(`Repeater "${f.name}" needs subFields.`);
      else {
        const names = f.subFields.map((x) => x.name);
        if (new Set(names).size !== names.length) issue(`Repeater "${f.name}": sub-field names must be unique.`);
        for (const sub of f.subFields) {
          if (sub.type === 'select' && !sub.options?.length) issue(`Repeater "${f.name}" sub-field "${sub.name}" needs options.`);
          if (sub.optionLabels) for (const k of Object.keys(sub.optionLabels)) if (!sub.options?.includes(k)) issue(`Option label "${k}" is not an option of "${f.name}.${sub.name}".`);
        }
      }
    } else if (f.subFields !== undefined) issue(`Only repeater fields have subFields ("${f.name}").`);
    if (f.index && NO_INDEX.has(f.type)) issue(`Field "${f.name}" (${f.type}) cannot be indexed.`);
    if (f.index && f.unique) issue(`Field "${f.name}" is already indexed by being unique; drop one of index/unique.`);
    if (f.default !== undefined) {
      if (NO_DEFAULT.has(f.type)) issue(`Field "${f.name}" (${f.type}) cannot have a default.`);
      else if (!validDefault(f)) issue(`Default of "${f.name}" is not a valid ${f.type} value.`);
    }
    if ((f.type === 'belongsTo' || f.type === 'manyToMany') && !f.target) issue(`Relation "${f.name}" needs a target model.`);
    if (f.unique && NO_UNIQUE.has(f.type)) issue(`Field "${f.name}" (${f.type}) cannot be unique.`);
    if (f.pattern !== undefined) {
      if (!TEXT_LIKE.has(f.type)) issue(`Only text fields can have a pattern ("${f.name}").`);
      try {
        new RegExp(f.pattern);
        const unsafe = unsafePatternReason(f.pattern);
        if (unsafe) issue(`Pattern of "${f.name}" is refused because ${unsafe}. Simplify it: it runs on what visitors type and could make the site very slow.`);
      } catch {
        issue(`Pattern of "${f.name}" is not a valid regular expression.`);
      }
    }
    if (f.min !== undefined && f.max !== undefined && f.min > f.max) issue(`Field "${f.name}": min is greater than max.`);
  });

export const ModelInputSchema = z
  .object({
    slug: identifier,
    label: z.string().trim().min(1).max(80),
    publicRead: z.boolean().default(false),
    publishable: z.boolean().optional(),
    ownerOnly: z.boolean().optional(),
    fields: z.array(FieldInputSchema).max(100),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.ownerOnly && m.publicRead) {
      ctx.addIssue({ code: 'custom', message: 'Owner-only records cannot also be readable by everyone.', path: ['publicRead'] });
    }
    if (m.ownerOnly && m.fields.some((f) => f.name === 'owner_id')) {
      ctx.addIssue({ code: 'custom', message: 'Owner-only models have a built-in "owner_id" field; rename yours.', path: ['fields'] });
    }
    if (m.publishable && m.fields.some((f) => f.name === 'status')) {
      ctx.addIssue({ code: 'custom', message: 'Publishable models have a built-in "status" field; rename your "status" field.', path: ['fields'] });
    }
    try {
      compileComputedFields(m.fields, builtinExprTypes(m));
    } catch (err) {
      if (!(err instanceof ExpressionError)) throw err;
      ctx.addIssue({ code: 'custom', message: err.message, path: ['fields'] });
    }
    const names = m.fields.map((f) => f.name);
    if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', message: 'Field names must be unique.', path: ['fields'] });
    const ids = m.fields.flatMap((f) => (f.id ? [f.id] : []));
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Field ids must be unique.', path: ['fields'] });
  });
export type ModelInput = z.input<typeof ModelInputSchema>;

/** Built-in columns computed fields may read. */
export function builtinExprTypes(m: { publishable?: boolean }): Record<string, ExprType> {
  return { id: 'string', created_at: 'string', updated_at: 'string', ...(m.publishable ? { status: 'string' as const } : {}) };
}

/** Fields that have a column in the model's own table. */
export const hasColumn = (f: ModelField) => f.type !== 'manyToMany' && f.type !== 'computed';

/** Typed helper for `models/<name>.ts`: `export default defineModel({ slug: 'product', label: 'Products', fields: [...] })`. */
export function defineModel(model: ModelInput): ModelInput {
  return model;
}

/**
 * Collection names of the WordPress REST API (`/wp-json/wp/v2/<name>`). Model slugs may not use them,
 * so the WordPress-style model endpoints never shadow a core route.
 */
export const WP_RESERVED_SLUGS = new Set(
  (
    'post posts page pages media attachment users comments categories tags taxonomies types statuses settings search ' +
    'blocks block_types block_renderer block_directory revisions autosaves themes plugins menus menu_items menu_locations ' +
    'navigation sidebars widgets widget_types templates template_parts global_styles font_families font_collections pattern_directory ' +
    'block_patterns'
  ).split(' ')
);

export const tableName = (slug: string) => `m_${slug}`;
export const joinTableName = (slug: string, field: string) => `m_${slug}__${field}`;
const uniqueIndexName = (slug: string, field: string) => `ux_m_${slug}_${field}`;
const plainIndexName = (slug: string, field: string) => `ix_m_${slug}_${field}`;
/**
 * MySQL name of a belongsTo foreign key. Keyed by the field id so a field rename keeps it, and
 * starting with `<table>_ibfk_` so MySQL renames it itself when the model's table is renamed.
 */
const mysqlFkName = (slug: string, field: ModelField) =>
  `${tableName(slug)}_ibfk_${createHash('sha256').update(field.id).digest('hex').slice(0, 12)}`;

/**
 * Everything engine-specific in model DDL and values. A new engine is one more `case`
 * (TypeScript reports the missing case once `DatabaseDialect` gains it).
 */
export function dialectDdl(dialect: DatabaseDialect) {
  const quote = (name: string): string => {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Unsafe SQL identifier: ${name}`);
    return dialect === 'mysql' ? `\`${name}\`` : `"${name}"`;
  };
  switch (dialect) {
    case 'sqlite':
      return {
        quote,
        // `key`: ids, foreign keys and unique columns (MySQL cannot index TEXT).
        // `long`: field values (rich text, JSON) that can be far longer than 64 KB.
        types: { text: 'TEXT', long: 'TEXT', key: 'TEXT', number: 'REAL', decimal: 'NUMERIC', boolean: 'INTEGER' },
        tableOptions: '',
        bool: (v: boolean): unknown => (v ? 1 : 0),
        renameTable: (from: string, to: string) => [`ALTER TABLE ${quote(from)} RENAME TO ${quote(to)}`],
        dropIndex: (_table: string, index: string) => `DROP INDEX IF EXISTS ${quote(index)}`,
      };
    case 'postgres':
      return {
        quote,
        types: { text: 'TEXT', long: 'TEXT', key: 'TEXT', number: 'DOUBLE PRECISION', decimal: 'NUMERIC', boolean: 'BOOLEAN' },
        tableOptions: '',
        bool: (v: boolean): unknown => v,
        // The primary-key index keeps its name on rename and index names are schema-wide.
        renameTable: (from: string, to: string) => [
          `ALTER TABLE ${quote(from)} RENAME TO ${quote(to)}`,
          `ALTER INDEX ${quote(`${from}_pkey`)} RENAME TO ${quote(`${to}_pkey`)}`,
        ],
        dropIndex: (_table: string, index: string) => `DROP INDEX IF EXISTS ${quote(index)}`,
      };
    case 'mysql':
      return {
        quote,
        // DECIMAL needs a scale on MySQL (plain NUMERIC is DECIMAL(10,0) and drops the cents).
        // TEXT holds only 65,535 bytes on MySQL; field values use LONGTEXT (like the core tables).
        types: { text: 'TEXT', long: 'LONGTEXT', key: 'VARCHAR(255)', number: 'DOUBLE', decimal: 'DECIMAL(38,10)', boolean: 'BOOLEAN' },
        tableOptions: ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
        bool: (v: boolean): unknown => v,
        // MySQL index names are per table, and it renames `<table>_ibfk_*` foreign keys itself.
        renameTable: (from: string, to: string) => [`RENAME TABLE ${quote(from)} TO ${quote(to)}`],
        dropIndex: (table: string, index: string) => `DROP INDEX ${quote(index)} ON ${quote(table)}`,
      };
  }
}

/** The built-in status column of publishable models. */
function statusColumn(dialect: DatabaseDialect): string {
  const d = dialectDdl(dialect);
  return `${d.quote('status')} ${d.types.key} NOT NULL DEFAULT 'draft'`;
}

/** The built-in owner column of owner-only models, and its index. */
const ownerColumn = (dialect: DatabaseDialect) => `${dialectDdl(dialect).quote('owner_id')} ${dialectDdl(dialect).types.key}`;
const ownerIndex = (slug: string) => `${tableName(slug)}__owner`;
const createOwnerIndex = (slug: string, dialect: DatabaseDialect) => {
  const { quote } = dialectDdl(dialect);
  return `CREATE INDEX ${quote(ownerIndex(slug))} ON ${quote(tableName(slug))} (${quote('owner_id')})`;
};

/** Column type of a field: indexed ones (relations, unique) need a key type on MySQL. */
function columnType(field: ModelField, dialect: DatabaseDialect): string {
  const { types } = dialectDdl(dialect);
  switch (field.type) {
    case 'number':
      return types.number;
    case 'decimal':
      return types.decimal;
    case 'boolean':
      return types.boolean;
    case 'belongsTo':
      return types.key;
    default:
      return field.unique || field.index ? types.key : types.long;
  }
}

/** MySQL ignores inline REFERENCES, so its foreign keys are separate, named clauses. */
const onDeleteSql = (f: ModelField): string =>
  f.onDelete === 'cascade' ? 'CASCADE' : f.onDelete === 'restrict' ? 'RESTRICT' : 'SET NULL';
function mysqlForeignKey(slug: string, field: ModelField): string {
  const { quote } = dialectDdl('mysql');
  return `CONSTRAINT ${quote(mysqlFkName(slug, field))} FOREIGN KEY (${quote(field.name)}) REFERENCES ${quote(tableName(field.target!))}(${quote('id')}) ON DELETE ${onDeleteSql(field)}`;
}

function columnDef(field: ModelField, dialect: DatabaseDialect): string {
  const d = dialectDdl(dialect);
  const col = `${d.quote(field.name)} ${columnType(field, dialect)}`;
  if (field.type === 'belongsTo' && dialect !== 'mysql') {
    return `${col} REFERENCES ${d.quote(tableName(field.target!))}(${d.quote('id')}) ON DELETE ${onDeleteSql(field)}`;
  }
  return col;
}

function createJoinTable(slug: string, field: ModelField, dialect: DatabaseDialect): string {
  const { quote, types, tableOptions } = dialectDdl(dialect);
  const ref = (target: string) => `REFERENCES ${quote(tableName(target))}(${quote('id')}) ON DELETE CASCADE`;
  if (dialect === 'mysql') {
    return (
      `CREATE TABLE ${quote(joinTableName(slug, field.name))} (` +
      `${quote('source_id')} ${types.key} NOT NULL, ${quote('target_id')} ${types.key} NOT NULL, ` +
      `PRIMARY KEY (${quote('source_id')}, ${quote('target_id')}), ` +
      `FOREIGN KEY (${quote('source_id')}) ${ref(slug)}, ` +
      `FOREIGN KEY (${quote('target_id')}) ${ref(field.target!)})${tableOptions}`
    );
  }
  return (
    `CREATE TABLE ${quote(joinTableName(slug, field.name))} (` +
    `${quote('source_id')} ${types.text} NOT NULL ${ref(slug)}, ` +
    `${quote('target_id')} ${types.text} NOT NULL ${ref(field.target!)}, ` +
    `PRIMARY KEY (${quote('source_id')}, ${quote('target_id')}))`
  );
}

const createUnique = (slug: string, field: string, dialect: DatabaseDialect) => {
  const { quote } = dialectDdl(dialect);
  return `CREATE UNIQUE INDEX ${quote(uniqueIndexName(slug, field))} ON ${quote(tableName(slug))} (${quote(field)})`;
};
const dropUnique = (slug: string, field: string, dialect: DatabaseDialect) =>
  dialectDdl(dialect).dropIndex(tableName(slug), uniqueIndexName(slug, field));
const createPlainIndex = (slug: string, field: string, dialect: DatabaseDialect) => {
  const { quote } = dialectDdl(dialect);
  return `CREATE INDEX ${quote(plainIndexName(slug, field))} ON ${quote(tableName(slug))} (${quote(field)})`;
};
const dropPlainIndex = (slug: string, field: string, dialect: DatabaseDialect) =>
  dialectDdl(dialect).dropIndex(tableName(slug), plainIndexName(slug, field));

export interface DestructiveChange {
  kind: 'removeField' | 'renameField' | 'renameModel' | 'removeModel' | 'typeChange';
  description: string;
  /** Table whose rows are affected and the column (or join table) that holds the data. */
  table: string;
  column?: string;
  joinTable?: string;
}

/** Text-stored types: changing between them rewrites no bytes, only validation. */
const TEXT_STORED = new Set<ModelFieldType>(['text', 'richtext', 'slug', 'email', 'url', 'select', 'date', 'datetime']);
/**
 * Guided safe conversions (task 149): text-stored <-> text-stored, number <-> decimal,
 * and text-stored <-> number/decimal/boolean (existing rows are checked first in the
 * service; incompatible rows refuse the change with their ids). Relations, media,
 * json, multiselect and computed never convert in place.
 */
export function isSafeTypeConversion(from: ModelFieldType, to: ModelFieldType): boolean {
  if (from === to) return true;
  if (TEXT_STORED.has(from) && TEXT_STORED.has(to)) return true;
  if ((from === 'number' && to === 'decimal') || (from === 'decimal' && to === 'number')) return true;
  if (TEXT_STORED.has(from) && (to === 'number' || to === 'decimal' || to === 'boolean')) return true;
  if ((from === 'number' || from === 'decimal' || from === 'boolean') && TEXT_STORED.has(to)) return true;
  return false;
}

export interface ChangePlan {
  statements: string[];
  destructive: DestructiveChange[];
}

/**
 * Plans the DDL that turns `prev` into `next` (either may be null: create / drop).
 * Field identity is the field `id`: same id + new name is a rename. Changing a field's type or
 * relation target is refused (remove the field and add a new one).
 */
export function planModelChange(prev: ModelDefinition | null, next: ModelDefinition | null, dialect: DatabaseDialect): ChangePlan {
  const d = dialectDdl(dialect);
  const statements: string[] = [];
  const destructive: DestructiveChange[] = [];

  if (!prev && next) {
    const scalar = next.fields.filter(hasColumn);
    statements.push(
      `CREATE TABLE ${d.quote(tableName(next.slug))} (${[
        `${d.quote('id')} ${d.types.key} PRIMARY KEY`,
        `${d.quote('created_at')} ${d.types.text} NOT NULL`,
        `${d.quote('updated_at')} ${d.types.text} NOT NULL`,
        ...(next.publishable ? [statusColumn(dialect)] : []),
        ...(next.ownerOnly ? [ownerColumn(dialect)] : []),
        ...scalar.map((f) => columnDef(f, dialect)),
        ...(dialect === 'mysql' ? scalar.filter((f) => f.type === 'belongsTo').map((f) => mysqlForeignKey(next.slug, f)) : []),
      ].join(', ')})${d.tableOptions}`
    );
    for (const f of next.fields) {
      if (f.type === 'manyToMany') statements.push(createJoinTable(next.slug, f, dialect));
      if (f.unique) statements.push(createUnique(next.slug, f.name, dialect));
      if (f.index) statements.push(createPlainIndex(next.slug, f.name, dialect));
    }
    if (next.ownerOnly) statements.push(createOwnerIndex(next.slug, dialect));
    return { statements, destructive };
  }

  if (prev && !next) {
    for (const f of prev.fields) {
      if (f.type === 'manyToMany') statements.push(`DROP TABLE ${d.quote(joinTableName(prev.slug, f.name))}`);
    }
    statements.push(`DROP TABLE ${d.quote(tableName(prev.slug))}`);
    destructive.push({ kind: 'removeModel', description: `Delete model "${prev.slug}" and all its records`, table: tableName(prev.slug) });
    return { statements, destructive };
  }

  if (!prev || !next) return { statements, destructive };

  const renamedModel = prev.slug !== next.slug;
  const nextById = new Map(next.fields.map((f) => [f.id, f]));
  const prevById = new Map(prev.fields.map((f) => [f.id, f]));

  for (const f of prev.fields) {
    const n = nextById.get(f.id);
    if (n && n.type !== f.type && !isSafeTypeConversion(f.type, n.type)) {
      throw new Error(`Field "${f.name}" cannot change type (${f.type} → ${n.type}). Remove it and add a new field.`);
    }
    if (n && (n.target ?? null) !== (f.target ?? null) && !(renamedModel && f.target === prev.slug && n.target === next.slug)) {
      throw new Error(`Relation "${f.name}" cannot change its target model. Remove it and add a new field.`);
    }
  }

  // 1. Unique indexes that go away or must be renamed are dropped first (before columns change).
  for (const f of prev.fields) {
    const n = nextById.get(f.id);
    if (f.unique && (!n || !n.unique || n.name !== f.name || renamedModel)) statements.push(dropUnique(prev.slug, f.name, dialect));
    if (f.index && (!n || !n.index || n.name !== f.name || renamedModel)) statements.push(dropPlainIndex(prev.slug, f.name, dialect));
  }

  if (prev.ownerOnly && (!next.ownerOnly || renamedModel)) statements.push(d.dropIndex(tableName(prev.slug), ownerIndex(prev.slug)));

  // 2. Model rename (main table and its join tables).
  if (renamedModel) {
    statements.push(...d.renameTable(tableName(prev.slug), tableName(next.slug)));
    for (const f of prev.fields) {
      if (f.type === 'manyToMany' && nextById.has(f.id)) {
        statements.push(...d.renameTable(joinTableName(prev.slug, f.name), joinTableName(next.slug, f.name)));
      }
    }
    destructive.push({
      kind: 'renameModel',
      description: `Rename model "${prev.slug}" to "${next.slug}" (API paths and permissions change)`,
      table: tableName(prev.slug),
    });
  }
  const table = d.quote(tableName(next.slug));

  // 3. Removed fields. Impact entries name the tables as they are before the change (counted first).
  if (prev.ownerOnly && !next.ownerOnly) {
    statements.push(`ALTER TABLE ${table} DROP COLUMN ${d.quote('owner_id')}`);
    destructive.push({ kind: 'removeField', description: 'Forget who owns each record (not owner-only any more)', table: tableName(prev.slug), column: 'owner_id' });
  }
  if (prev.publishable && !next.publishable) {
    statements.push(`ALTER TABLE ${table} DROP COLUMN ${d.quote('status')}`);
    destructive.push({ kind: 'removeField', description: 'Remove the draft/published status (not publishable any more)', table: tableName(prev.slug), column: 'status' });
  }
  for (const f of prev.fields) {
    if (nextById.has(f.id) || f.type === 'computed') continue;
    if (f.type === 'manyToMany') {
      statements.push(`DROP TABLE ${d.quote(joinTableName(prev.slug, f.name))}`);
      destructive.push({ kind: 'removeField', description: `Remove field "${f.name}"`, table: tableName(prev.slug), joinTable: joinTableName(prev.slug, f.name) });
    } else {
      // MySQL refuses to drop a column that a foreign key still uses.
      const dropFk = dialect === 'mysql' && f.type === 'belongsTo' ? `DROP FOREIGN KEY ${d.quote(mysqlFkName(next.slug, f))}, ` : '';
      statements.push(`ALTER TABLE ${table} ${dropFk}DROP COLUMN ${d.quote(f.name)}`);
      destructive.push({ kind: 'removeField', description: `Remove field "${f.name}"`, table: tableName(prev.slug), column: f.name });
    }
  }

  // 4. Renamed fields.
  for (const f of prev.fields) {
    const n = nextById.get(f.id);
    if (!n || n.name === f.name || f.type === 'computed') continue;
    if (f.type === 'manyToMany') {
      statements.push(...d.renameTable(joinTableName(next.slug, f.name), joinTableName(next.slug, n.name)));
    } else {
      statements.push(`ALTER TABLE ${table} RENAME COLUMN ${d.quote(f.name)} TO ${d.quote(n.name)}`);
    }
    destructive.push({
      kind: 'renameField',
      description: `Rename field "${f.name}" to "${n.name}"`,
      table: tableName(prev.slug),
      ...(f.type === 'manyToMany' ? { joinTable: joinTableName(prev.slug, f.name) } : { column: f.name }),
    });
  }

  // 4b. Safe type conversions (task 149). Destructive: confirm + backup + snapshot first.
  for (const f of prev.fields) {
    const n = nextById.get(f.id);
    if (!n || n.type === f.type) continue;
    const col = d.quote(n.name);
    const fromText = TEXT_STORED.has(f.type);
    const toText = TEXT_STORED.has(n.type);
    if (dialect === 'postgres') {
      const target = toText ? d.types.long : columnType(n, dialect);
      const cast = toText ? `${col}::text` : n.type === 'boolean' ? `(${col} IN ('1', 'true', 't', 'yes'))` : `NULLIF(${col}, '')::${target}`;
      statements.push(`ALTER TABLE ${table} ALTER COLUMN ${col} TYPE ${target} USING ${cast}`);
    } else if (dialect === 'mysql') {
      if (n.type === 'boolean') statements.push(`UPDATE ${table} SET ${col} = CASE WHEN ${col} IN ('1', 'true', 't', 'yes') THEN 1 WHEN ${col} IS NULL OR ${col} = '' THEN NULL ELSE 0 END`);
      else if (!fromText && toText) statements.push(`UPDATE ${table} SET ${col} = CAST(${col} AS CHAR)`);
      else if (fromText && !toText) statements.push(`UPDATE ${table} SET ${col} = NULLIF(${col}, '')`);
      statements.push(`ALTER TABLE ${table} MODIFY COLUMN ${col} ${toText ? (n.unique || n.index ? d.types.key : d.types.long) : columnType(n, dialect)}`);
    } else if (!fromText || !toText) {
      // SQLite type affinity: rewrite the values in the new shape.
      const cast = toText ? `CAST(${col} AS TEXT)` : n.type === 'boolean' ? `CASE WHEN ${col} IN ('1', 'true', 't', 'yes', 1) THEN 1 WHEN ${col} IS NULL OR ${col} = '' THEN NULL ELSE 0 END` : `CAST(NULLIF(${col}, '') AS ${n.type === 'number' ? 'REAL' : 'NUMERIC'})`;
      statements.push(`UPDATE ${table} SET ${col} = ${cast} WHERE ${col} IS NOT NULL`);
    }
    destructive.push({
      kind: 'typeChange',
      description: `Change field "${n.name}" type (${f.type} → ${n.type})`,
      table: tableName(prev.slug),
      column: f.name,
    });
  }

  // 5. Added fields. Records that existed before a model became publishable stay visible (published).
  // Records that existed before a model became owner-only have no owner: only `:all` holders see them.
  if (next.ownerOnly && !prev.ownerOnly) statements.push(`ALTER TABLE ${table} ADD COLUMN ${ownerColumn(dialect)}`);
  if (next.ownerOnly && (!prev.ownerOnly || renamedModel)) statements.push(createOwnerIndex(next.slug, dialect));
  if (next.publishable && !prev.publishable) {
    statements.push(`ALTER TABLE ${table} ADD COLUMN ${statusColumn(dialect)}`, `UPDATE ${table} SET ${d.quote('status')} = 'published'`);
  }
  for (const n of next.fields) {
    if (prevById.has(n.id) || n.type === 'computed') continue;
    if (n.type === 'manyToMany') statements.push(createJoinTable(next.slug, n, dialect));
    else if (dialect === 'mysql' && n.type === 'belongsTo') statements.push(`ALTER TABLE ${table} ADD COLUMN ${columnDef(n, dialect)}, ADD ${mysqlForeignKey(next.slug, n)}`);
    else statements.push(`ALTER TABLE ${table} ADD COLUMN ${columnDef(n, dialect)}`);
  }

  // 6. Unique indexes that are new or were dropped in step 1.
  for (const n of next.fields) {
    const f = prevById.get(n.id);
    if (n.unique && (!f || !f.unique || f.name !== n.name || renamedModel)) {
      // An existing MySQL TEXT/LONGTEXT column becomes VARCHAR first (fails if a value is longer than 255).
      if (f && !f.unique && dialect === 'mysql' && columnType(f, dialect) === d.types.long) {
        statements.push(`ALTER TABLE ${table} MODIFY COLUMN ${d.quote(n.name)} ${d.types.key}`);
      }
      statements.push(createUnique(next.slug, n.name, dialect));
    }
  }

  for (const n of next.fields) {
    const f = prevById.get(n.id);
    if (n.index && (!f || !f.index || f.name !== n.name || renamedModel)) {
      if (f && !f.index && dialect === 'mysql' && columnType({ ...f, index: false }, dialect) === d.types.long) {
        statements.push(`ALTER TABLE ${table} MODIFY COLUMN ${d.quote(n.name)} ${d.types.key}`);
      }
      statements.push(createPlainIndex(next.slug, n.name, dialect));
    }
  }

  return { statements, destructive };
}
