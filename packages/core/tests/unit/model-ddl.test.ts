import { describe, expect, it } from 'vitest';
import {
  dialectDdl,
  isValidIdentifier,
  ModelInputSchema,
  planModelChange,
  type ModelDefinition,
} from '../../src/server/services/schema/model-ddl.js';
import { modelTypesSource, recordSchema, tooLongBlocker } from '../../src/server/services/schema/model-service.js';

const product: ModelDefinition = {
  slug: 'product',
  label: 'Product',
  publicRead: false,
  fields: [
    { id: 'f1', name: 'name', label: 'Name', type: 'text', required: true, unique: true },
    { id: 'f2', name: 'price', label: 'Price', type: 'decimal' },
    { id: 'f3', name: 'active', label: 'Active', type: 'boolean' },
    { id: 'f4', name: 'category', label: 'Category', type: 'belongsTo', target: 'category' },
    { id: 'f5', name: 'tags', label: 'Tags', type: 'manyToMany', target: 'tag' },
  ],
};

describe('F12 model DDL', () => {
  it('accepts only safe identifiers (injection attempts, reserved words, length)', () => {
    for (const ok of ['product', 'blog_post', 'a1', 'x'.repeat(24)]) expect(isValidIdentifier(ok)).toBe(true);
    for (const bad of [
      'x"; DROP TABLE users; --',
      "a'b",
      'a b',
      'Product',
      '1abc',
      '_hidden',
      'a__b',
      'trailing_',
      'a-b',
      'x'.repeat(25),
      'select',
      'id',
      'created_at',
      'table',
      'user',
      'naïve',
      'a;b',
      '',
    ]) {
      expect(isValidIdentifier(bad), bad).toBe(false);
    }
    const bad = ModelInputSchema.safeParse({
      slug: 'ok',
      label: 'Ok',
      fields: [{ name: 'x" TEXT); DROP TABLE users; --', label: 'X', type: 'text' }],
    });
    expect(bad.success).toBe(false);
    expect(ModelInputSchema.safeParse({ slug: 'ok', label: 'Ok', fields: [{ name: 'c', label: 'C', type: 'belongsTo', target: 'users"--' }] }).success).toBe(false);
    expect(() => dialectDdl('sqlite').quote('a"b')).toThrow(/Unsafe/);
  });

  it('validates field rules in the definition', () => {
    const parse = (field: Record<string, unknown>) => ModelInputSchema.safeParse({ slug: 'm', label: 'M', fields: [{ name: 'f', label: 'F', ...field }] }).success;
    expect(parse({ type: 'select' })).toBe(false); // needs options
    expect(parse({ type: 'belongsTo' })).toBe(false); // needs target
    expect(parse({ type: 'json', unique: true })).toBe(false);
    expect(parse({ type: 'number', pattern: '^1' })).toBe(false);
    expect(parse({ type: 'text', pattern: '([' })).toBe(false);
    expect(parse({ type: 'text', min: 5, max: 2 })).toBe(false);
    expect(parse({ type: 'text', pattern: '^[A-Z]+$', min: 1, max: 9, unique: true })).toBe(true);
    expect(ModelInputSchema.safeParse({ slug: 'm', label: 'M', fields: [{ name: 'a', label: 'A', type: 'text' }, { name: 'a', label: 'B', type: 'text' }] }).success).toBe(false);
  });

  it('refuses field patterns that can hang the server on public input (F14)', () => {
    const parse = (pattern: string) =>
      ModelInputSchema.safeParse({ slug: 'm', label: 'M', fields: [{ name: 'f', label: 'F', type: 'text', pattern }] }).success;
    // Nested or overlapping repetition: the classic catastrophic-backtracking shapes.
    for (const bad of ['^(a+)+$', '(a*)*', '^(a|aa)+$', '(.*)*x', '^(\\w+\\s?)*$', '(x+x+)+y', '([a-z]+)*$', '(a|a)*', '^(.+)+$']) {
      expect(parse(bad), bad).toBe(false);
    }
    // Open-ended repeats right next to each other are slow on a failing input even with no group.
    for (const bad of ['.*.*.*.*.*z', '\\w+\\w+\\w+\\w+!', '[a-z]+-?[a-z]+-?[a-z]+$']) expect(parse(bad), bad).toBe(false);
    // Back-references and look-around are the other ways to make matching expensive.
    for (const bad of ['(a)\\1', '^(?=.*x).*$', '(?<=a)b', '(?!a)b', '(?<n>a)\\k<n>']) expect(parse(bad), bad).toBe(false);
    // Ordinary patterns people write stay fine.
    for (const good of ['^[A-Z]{3}-\\d+$', '^[a-z0-9-]+$', '^(https?://)?[\\w.-]+$', '^(\\+?\\d{1,3})?[\\d ]{6,14}$', '^(ab)+$', '^[A-Z](?:[a-z]+)$', '^\\d{4}-\\d{2}-\\d{2}$', '^[a-z]+@[a-z]+\\.[a-z]+$', '^.*foo.*$', '^[\\w.]+ [\\w.]+$']) {
      expect(parse(good), good).toBe(true);
    }
  });

  it('generates create and drop DDL for SQLite and PostgreSQL', () => {
    const sqlite = planModelChange(null, product, 'sqlite').statements;
    expect(sqlite[0]).toBe(
      'CREATE TABLE "m_product" ("id" TEXT PRIMARY KEY, "created_at" TEXT NOT NULL, "updated_at" TEXT NOT NULL, "name" TEXT, "price" NUMERIC, "active" INTEGER, ' +
        '"category" TEXT REFERENCES "m_category"("id") ON DELETE SET NULL)'
    );
    expect(sqlite).toContain(
      'CREATE TABLE "m_product__tags" ("source_id" TEXT NOT NULL REFERENCES "m_product"("id") ON DELETE CASCADE, "target_id" TEXT NOT NULL REFERENCES "m_tag"("id") ON DELETE CASCADE, PRIMARY KEY ("source_id", "target_id"))'
    );
    expect(sqlite).toContain('CREATE UNIQUE INDEX "ux_m_product_name" ON "m_product" ("name")');
    const pg = planModelChange(null, product, 'postgres').statements;
    expect(pg[0]).toContain('"active" BOOLEAN');

    const drop = planModelChange(product, null, 'sqlite');
    expect(drop.statements).toEqual(['DROP TABLE "m_product__tags"', 'DROP TABLE "m_product"']);
    expect(drop.destructive[0]!.kind).toBe('removeModel');
  });

  it('diffs by field id: add, rename, remove, unique toggles and model rename', () => {
    const next: ModelDefinition = {
      ...product,
      slug: 'item',
      fields: [
        { ...product.fields[0]!, name: 'title' }, // rename, still unique
        { ...product.fields[1]!, unique: true }, // now unique
        { ...product.fields[3]! },
        { ...product.fields[4]!, name: 'labels' }, // rename m2m
        { id: 'f6', name: 'sku', label: 'SKU', type: 'text' }, // added
        // f3 "active" removed
      ],
    };
    const plan = planModelChange(product, next, 'postgres');
    expect(plan.statements).toEqual([
      'DROP INDEX IF EXISTS "ux_m_product_name"',
      'ALTER TABLE "m_product" RENAME TO "m_item"',
      'ALTER INDEX "m_product_pkey" RENAME TO "m_item_pkey"',
      'ALTER TABLE "m_product__tags" RENAME TO "m_item__tags"',
      'ALTER INDEX "m_product__tags_pkey" RENAME TO "m_item__tags_pkey"',
      'ALTER TABLE "m_item" DROP COLUMN "active"',
      'ALTER TABLE "m_item" RENAME COLUMN "name" TO "title"',
      'ALTER TABLE "m_item__tags" RENAME TO "m_item__labels"',
      'ALTER INDEX "m_item__tags_pkey" RENAME TO "m_item__labels_pkey"',
      'ALTER TABLE "m_item" ADD COLUMN "sku" TEXT',
      'CREATE UNIQUE INDEX "ux_m_item_title" ON "m_item" ("title")',
      'CREATE UNIQUE INDEX "ux_m_item_price" ON "m_item" ("price")',
    ]);
    expect(plan.destructive.map((d) => d.kind)).toEqual(['renameModel', 'removeField', 'renameField', 'renameField']);
    // Impact is counted on the tables as they are before the change.
    expect(plan.destructive.find((d) => d.kind === 'removeField')).toMatchObject({ table: 'm_product', column: 'active' });

    // Adding fields only is not destructive.
    const additive = planModelChange(product, { ...product, fields: [...product.fields, { id: 'f9', name: 'note', label: 'Note', type: 'text' }] }, 'sqlite');
    expect(additive.destructive).toEqual([]);
    expect(additive.statements).toEqual(['ALTER TABLE "m_product" ADD COLUMN "note" TEXT']);

    // Safe conversions (task 149) are planned as destructive type changes, not refused.
    const converted = planModelChange(product, { ...product, fields: [{ ...product.fields[1]!, type: 'text' }] }, 'sqlite');
    expect(converted.destructive.map((d) => d.kind)).toContain('typeChange');
    expect(converted.statements.join(' ')).toContain('CAST("price" AS TEXT)');
    expect(() => planModelChange(product, { ...product, fields: [{ ...product.fields[1]!, type: 'belongsTo', target: 'category' }] }, 'sqlite')).toThrow(/cannot change type/);
    expect(() => planModelChange(product, { ...product, fields: [{ ...product.fields[3]!, target: 'brand' }] }, 'sqlite')).toThrow(/target/);
  });

  it('generates MySQL DDL: backticks, VARCHAR keys, named foreign keys, RENAME TABLE', () => {
    const create = planModelChange(null, product, 'mysql').statements;
    expect(create[0]).toBe(
      'CREATE TABLE `m_product` (`id` VARCHAR(255) PRIMARY KEY, `created_at` TEXT NOT NULL, `updated_at` TEXT NOT NULL, `name` VARCHAR(255), `price` DECIMAL(38,10), `active` BOOLEAN, ' +
        '`category` VARCHAR(255), CONSTRAINT `m_product_ibfk_608cdb524384` FOREIGN KEY (`category`) REFERENCES `m_category`(`id`) ON DELETE SET NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );
    expect(create).toContain(
      'CREATE TABLE `m_product__tags` (`source_id` VARCHAR(255) NOT NULL, `target_id` VARCHAR(255) NOT NULL, PRIMARY KEY (`source_id`, `target_id`), ' +
        'FOREIGN KEY (`source_id`) REFERENCES `m_product`(`id`) ON DELETE CASCADE, FOREIGN KEY (`target_id`) REFERENCES `m_tag`(`id`) ON DELETE CASCADE) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
    );

    const next: ModelDefinition = {
      ...product,
      slug: 'item',
      fields: [
        { ...product.fields[0]!, name: 'title' },
        { ...product.fields[1]!, unique: true }, // decimal: indexable as is
        { ...product.fields[2]! },
        { id: 'f6', name: 'sku', label: 'SKU', type: 'text' },
        { id: 'f7', name: 'brand', label: 'Brand', type: 'belongsTo', target: 'brand' },
        // f4 "category" (belongsTo) and f5 "tags" (manyToMany) removed
      ],
    };
    expect(planModelChange(product, next, 'mysql').statements).toEqual([
      'DROP INDEX `ux_m_product_name` ON `m_product`',
      'RENAME TABLE `m_product` TO `m_item`',
      // The foreign key followed the table rename (its name starts with "<table>_ibfk_").
      'ALTER TABLE `m_item` DROP FOREIGN KEY `m_item_ibfk_608cdb524384`, DROP COLUMN `category`',
      'DROP TABLE `m_product__tags`',
      'ALTER TABLE `m_item` RENAME COLUMN `name` TO `title`',
      'ALTER TABLE `m_item` ADD COLUMN `sku` LONGTEXT',
      'ALTER TABLE `m_item` ADD COLUMN `brand` VARCHAR(255), ADD CONSTRAINT `m_item_ibfk_9327ca99aaea` FOREIGN KEY (`brand`) REFERENCES `m_brand`(`id`) ON DELETE SET NULL',
      'CREATE UNIQUE INDEX `ux_m_item_title` ON `m_item` (`title`)',
      'CREATE UNIQUE INDEX `ux_m_item_price` ON `m_item` (`price`)',
    ]);

    // A LONGTEXT column that becomes unique is turned into VARCHAR first.
    const unique = planModelChange(next, { ...next, fields: next.fields.map((f) => (f.name === 'sku' ? { ...f, unique: true } : f)) }, 'mysql');
    expect(unique.statements).toEqual([
      'ALTER TABLE `m_item` MODIFY COLUMN `sku` VARCHAR(255)',
      'CREATE UNIQUE INDEX `ux_m_item_sku` ON `m_item` (`sku`)',
    ]);
    expect(dialectDdl('mysql').quote('m_item')).toBe('`m_item`');
  });

  it('stores MySQL long text in LONGTEXT and caps unique MySQL text at the key length (scan B23)', () => {
    // TEXT holds 65,535 bytes on MySQL; a rich-text field allows 200,000 characters.
    const article: ModelDefinition = {
      slug: 'article',
      label: 'Article',
      publicRead: false,
      fields: [
        { id: 'a1', name: 'body', label: 'Body', type: 'richtext' },
        { id: 'a2', name: 'data', label: 'Data', type: 'json' },
        { id: 'a3', name: 'code', label: 'Code', type: 'url', unique: true },
      ],
    };
    const [create] = planModelChange(null, article, 'mysql').statements;
    expect(create).toContain('`body` LONGTEXT');
    expect(create).toContain('`data` LONGTEXT');
    expect(create).toContain('`code` VARCHAR(255)');
    expect(planModelChange(null, article, 'sqlite').statements[0]).toContain('"body" TEXT');

    const long = 'é'.repeat(40_000); // 80,000 bytes in utf8mb4
    expect(recordSchema(article, false, 'mysql').safeParse({ body: long }).success).toBe(true);
    // A unique column is VARCHAR(255) on MySQL: refuse a longer value with a field error, not a database error.
    const url = `https://example.com/${'a'.repeat(300)}`;
    expect(recordSchema(article, false, 'mysql').safeParse({ code: url }).success).toBe(false);
    expect(recordSchema(article, false, 'sqlite').safeParse({ code: url }).success).toBe(true);
    expect(recordSchema(article).safeParse({ code: url }).success).toBe(true);

    // An indexed (not unique) text column is also VARCHAR(255) on MySQL, so the same cap applies.
    const indexed: ModelDefinition = {
      slug: 'thing', label: 'Things', publicRead: false,
      fields: [
        { id: 'b1', name: 'sku', label: 'SKU', type: 'text', index: true },
        { id: 'b2', name: 'link', label: 'Link', type: 'url', index: true },
      ],
    };
    expect(planModelChange(null, indexed, 'mysql').statements[0]).toContain('`sku` VARCHAR(255)');
    expect(recordSchema(indexed, false, 'mysql').safeParse({ sku: 'a'.repeat(255) }).success).toBe(true);
    expect(recordSchema(indexed, false, 'mysql').safeParse({ sku: 'a'.repeat(256) }).success).toBe(false);
    expect(recordSchema(indexed, false, 'mysql').safeParse({ link: url }).success).toBe(false);
    expect(recordSchema(indexed, false, 'sqlite').safeParse({ sku: 'a'.repeat(256) }).success).toBe(true);
    expect(recordSchema(indexed, false, 'postgres').safeParse({ sku: 'a'.repeat(256) }).success).toBe(true);
  });

  it('builds record validation and TypeScript types from the fields', () => {
    const schema = recordSchema({
      ...product,
      fields: [
        { id: 'a', name: 'name', label: 'Name', type: 'text', required: true, min: 2, max: 5, pattern: '^[a-z]+$' },
        { id: 'b', name: 'price', label: 'Price', type: 'decimal', min: 0 },
        { id: 'c', name: 'mail', label: 'Mail', type: 'email' },
        { id: 'd', name: 'when', label: 'When', type: 'datetime' },
      ],
    });
    expect(schema.safeParse({ name: 'abc', price: '9.50', mail: '', when: '2026-01-02' }).data).toEqual({
      name: 'abc',
      price: '9.50',
      mail: null,
      when: '2026-01-02T00:00:00.000Z',
    });
    expect(schema.safeParse({}).success).toBe(false); // required
    expect(schema.safeParse({ name: 'a' }).success).toBe(false); // min
    expect(schema.safeParse({ name: 'abcdef' }).success).toBe(false); // max
    expect(schema.safeParse({ name: 'ABC' }).success).toBe(false); // pattern
    expect(schema.safeParse({ name: 'abc', price: -1 }).success).toBe(false);
    expect(schema.safeParse({ name: 'abc', mail: 'nope' }).success).toBe(false);
    expect(schema.safeParse({ name: 'abc', extra: 1 }).success).toBe(false); // unknown key

    const types = modelTypesSource([product]);
    expect(types).toContain('export interface Product {');
    expect(types).toContain('  name: string;');
    expect(types).toContain('  active: boolean | null;');
    expect(types).toContain('  tags: string[];');
    expect(types).toContain('  product: Product;');
  });

  it('plans plain indexes: create, toggle, rename and drop follow the field', () => {
    const base: ModelDefinition = {
      slug: 'gadget', label: 'Gadget', publicRead: false,
      fields: [{ id: 'a', name: 'sku', label: 'SKU', type: 'text', index: true }],
    };
    expect(planModelChange(null, base, 'sqlite').statements).toContain('CREATE INDEX "ix_m_gadget_sku" ON "m_gadget" ("sku")');
    const off: ModelDefinition = { ...base, fields: [{ id: 'a', name: 'sku', label: 'SKU', type: 'text' }] };
    expect(planModelChange(base, off, 'sqlite').statements).toEqual(['DROP INDEX IF EXISTS "ix_m_gadget_sku"']);
    expect(planModelChange(off, base, 'mysql').statements).toEqual([
      'ALTER TABLE `m_gadget` MODIFY COLUMN `sku` VARCHAR(255)',
      'CREATE INDEX `ix_m_gadget_sku` ON `m_gadget` (`sku`)',
    ]);
    const renamed: ModelDefinition = { ...base, fields: [{ id: 'a', name: 'code', label: 'SKU', type: 'text', index: true }] };
    expect(planModelChange(base, renamed, 'sqlite').statements).toEqual([
      'DROP INDEX IF EXISTS "ix_m_gadget_sku"',
      'ALTER TABLE "m_gadget" RENAME COLUMN "sku" TO "code"',
      'CREATE INDEX "ix_m_gadget_code" ON "m_gadget" ("code")',
    ]);
    const removed: ModelDefinition = { ...base, fields: [] };
    expect(planModelChange(base, removed, 'sqlite').statements).toEqual([
      'DROP INDEX IF EXISTS "ix_m_gadget_sku"',
      'ALTER TABLE "m_gadget" DROP COLUMN "sku"',
    ]);
  });

  it('refuses defaults and indexes that do not fit the field', () => {
    const ok = (fields: unknown[]) => ModelInputSchema.safeParse({ slug: 'gadget', label: 'G', fields }).success;
    expect(ok([{ name: 'd', label: 'D', type: 'date', default: '2026-02-28', help: 'When' }])).toBe(true);
    expect(ok([{ name: 'd', label: 'D', type: 'date', default: '2026-02-30' }])).toBe(false);
    expect(ok([{ name: 'c', label: 'C', type: 'multiselect', options: ['a'], default: ['a'] }])).toBe(true);
    expect(ok([{ name: 'c', label: 'C', type: 'multiselect', options: ['a'], default: ['b'] }])).toBe(false);
    expect(ok([{ name: 'c', label: 'C', type: 'multiselect' }])).toBe(false); // options required
    expect(ok([{ name: 'j', label: 'J', type: 'json', default: {} }])).toBe(false);
    expect(ok([{ name: 'j', label: 'J', type: 'json', index: true }])).toBe(false);
    expect(ok([{ name: 't', label: 'T', type: 'text', unique: true, index: true }])).toBe(false);
    expect(ok([{ name: 'n', label: 'N', type: 'number', min: 5, default: 1 }])).toBe(false);
  });

  it('MySQL/MariaDB: a field gaining unique or index is length-checked before DDL', async () => {
    const queries: string[] = [];
    const conn = {
      dialect: 'mysql',
      mysql: { pool: { query: async (text: string) => { queries.push(text); return [[{ x: 1 }]]; } } },
    } as never;
    const prev: ModelDefinition = { slug: 'note', label: 'Note', publicRead: false, fields: [{ id: 'a', name: 'body', label: 'Body', type: 'text' }] };
    for (const flag of [{ unique: true }, { index: true }]) {
      const next: ModelDefinition = { ...prev, fields: [{ ...prev.fields[0]!, ...flag }] };
      await expect(tooLongBlocker(conn, prev, next)).resolves.toMatch(/longer than 255 characters.*nothing was changed/);
    }
    // Gaining unique while already indexed (and the reverse) is checked too.
    const indexed: ModelDefinition = { ...prev, fields: [{ ...prev.fields[0]!, index: true }] };
    const unique: ModelDefinition = { ...prev, fields: [{ ...prev.fields[0]!, unique: true }] };
    await expect(tooLongBlocker(conn, indexed, unique)).resolves.toMatch(/longer than 255/);
    await expect(tooLongBlocker(conn, unique, indexed)).resolves.toMatch(/longer than 255/);
    expect(queries.every((q) => q.includes('CHAR_LENGTH(`body`) > 255'))).toBe(true);
    // No key gained, no check; other engines keep TEXT keys and are not capped.
    await expect(tooLongBlocker(conn, prev, prev)).resolves.toBeNull();
    await expect(tooLongBlocker({ dialect: 'postgres' } as never, prev, unique)).resolves.toBeNull();
  });
});
