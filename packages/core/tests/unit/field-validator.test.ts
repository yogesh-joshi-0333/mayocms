import { describe, it, expect } from 'vitest';
import {
  deserializeFieldValue,
  validateCustomFields,
} from '../../src/server/services/schema/field-validator.js';
import type { CustomFieldDefinitionRow } from '../../src/server/db/schema.js';

const SAMPLE_DEFS: CustomFieldDefinitionRow[] = [
  {
    id: 'f1',
    postTypeId: 'cpt1',
    fieldKey: 'client_name',
    fieldLabel: 'Client Name',
    fieldType: 'text',
    isRequired: true,
    optionsJson: null,
    defaultValue: null,
    sortOrder: 0,
  },
  {
    id: 'f2',
    postTypeId: 'cpt1',
    fieldKey: 'budget',
    fieldLabel: 'Budget',
    fieldType: 'number',
    isRequired: false,
    optionsJson: null,
    defaultValue: null,
    sortOrder: 1,
  },
  {
    id: 'f3',
    postTypeId: 'cpt1',
    fieldKey: 'is_featured',
    fieldLabel: 'Featured',
    fieldType: 'boolean',
    isRequired: false,
    optionsJson: null,
    defaultValue: 'false',
    sortOrder: 2,
  },
  {
    id: 'f4',
    postTypeId: 'cpt1',
    fieldKey: 'category',
    fieldLabel: 'Category',
    fieldType: 'select',
    isRequired: false,
    optionsJson: JSON.stringify(['web', 'mobile']),
    defaultValue: null,
    sortOrder: 3,
  },
];

describe('TASK-302: Custom Field Validator', () => {
  it('validates valid custom field values and applies default values', () => {
    const res = validateCustomFields(SAMPLE_DEFS, {
      client_name: 'Acme Corp',
      budget: 5000,
      category: 'web',
    });

    expect(res.valid).toBe(true);
    if (res.valid) {
      expect(res.entries).toHaveLength(4);
      expect(res.entries.find((e) => e.fieldKey === 'budget')?.serializedValue).toBe('5000');
      expect(res.entries.find((e) => e.fieldKey === 'is_featured')?.serializedValue).toBe('false');
    }
  });

  it('rejects missing required fields, non-numeric numbers, and invalid select options', () => {
    const res = validateCustomFields(SAMPLE_DEFS, {
      budget: 'not-a-number',
      category: 'desktop',
    });

    expect(res.valid).toBe(false);
    if (!res.valid) {
      const keys = res.issues.map((i) => i.fieldKey);
      expect(keys).toContain('client_name');
      expect(keys).toContain('budget');
      expect(keys).toContain('category');
    }
  });

  it('deserializes stored string values back to native JS types', () => {
    expect(deserializeFieldValue('number', '42.5')).toBe(42.5);
    expect(deserializeFieldValue('boolean', 'true')).toBe(true);
    expect(deserializeFieldValue('boolean', 'false')).toBe(false);
    expect(deserializeFieldValue('text', 'hello')).toBe('hello');
  });
});

describe('deeply nested JSON field values', () => {
  const nest = (depth: number): Record<string, unknown> => {
    let v: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < depth; i++) v = { a: v };
    return v;
  };
  const def = (fieldType: string): CustomFieldDefinitionRow[] => [
    {
      id: 'f1',
      postTypeId: 'cpt1',
      fieldKey: 'data',
      fieldLabel: 'Data',
      fieldType,
      isRequired: false,
      optionsJson: null,
      defaultValue: null,
      sortOrder: 0,
    } as CustomFieldDefinitionRow,
  ];

  it('rejects a deeply nested json value instead of overflowing in JSON.stringify', () => {
    expect(validateCustomFields(def('json'), { data: nest(20_000) }).valid).toBe(false);
    expect(validateCustomFields(def('json'), { data: nest(10) }).valid).toBe(true);
  });

  it('rejects deeply nested repeater items', () => {
    expect(validateCustomFields(def('repeater'), { data: [nest(20_000)] }).valid).toBe(false);
  });
});
