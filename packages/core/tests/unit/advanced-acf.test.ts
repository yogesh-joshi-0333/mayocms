import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinitionRow } from '../../src/server/db/schema.js';
import {
  deserializeFieldValue,
  validateCustomFields,
} from '../../src/server/services/schema/field-validator.js';

function makeDef(
  fieldKey: string,
  fieldType: CustomFieldDefinitionRow['fieldType'],
  options?: { isRequired?: boolean; optionsJson?: string | null }
): CustomFieldDefinitionRow {
  return {
    id: `def-${fieldKey}`,
    postTypeId: 'cpt-1',
    fieldKey,
    fieldLabel: fieldKey,
    fieldType,
    isRequired: options?.isRequired ?? false,
    optionsJson: options?.optionsJson ?? null,
    defaultValue: null,
    sortOrder: 0,
  };
}

describe('Feature 5: Advanced Custom-Field Types & Relationships', () => {
  it('validates and round-trips multiselect, relation, media, repeater, and json fields', () => {
    const defs = [
      makeDef('tags', 'multiselect', { optionsJson: JSON.stringify(['ts', 'astro', 'sqlite']) }),
      makeDef('relatedPosts', 'relation', { isRequired: true }),
      makeDef('coverMediaId', 'media'),
      makeDef('specs', 'repeater'),
      makeDef('metadata', 'json'),
    ];

    const res = validateCustomFields(defs, {
      tags: ['ts', 'sqlite'],
      relatedPosts: ['post-1', 'post-2'],
      coverMediaId: 'media-uuid-123',
      specs: [{ label: 'License', value: 'MIT' }],
      metadata: { featured: true, rank: 1 },
    });

    expect(res.valid).toBe(true);
    if (!res.valid) return;

    const byKey = new Map(res.entries.map((e) => [e.fieldKey, e.serializedValue]));
    expect(deserializeFieldValue('multiselect', byKey.get('tags')!)).toEqual(['ts', 'sqlite']);
    expect(deserializeFieldValue('relation', byKey.get('relatedPosts')!)).toEqual(['post-1', 'post-2']);
    expect(deserializeFieldValue('media', byKey.get('coverMediaId')!)).toBe('media-uuid-123');
    expect(deserializeFieldValue('repeater', byKey.get('specs')!)).toEqual([
      { label: 'License', value: 'MIT' },
    ]);
    expect(deserializeFieldValue('json', byKey.get('metadata')!)).toEqual({ featured: true, rank: 1 });
  });

  it('rejects invalid multiselect options, invalid repeater items, and empty required relations', () => {
    const defs = [
      makeDef('tags', 'multiselect', { optionsJson: JSON.stringify(['ts', 'astro']) }),
      makeDef('relatedPosts', 'relation', { isRequired: true }),
      makeDef('specs', 'repeater'),
    ];

    const res = validateCustomFields(defs, {
      tags: ['php'],
      relatedPosts: [],
      specs: ['not-an-object'],
    });

    expect(res.valid).toBe(false);
    if (res.valid) return;
    expect(res.issues.map((i) => i.fieldKey)).toEqual(['tags', 'relatedPosts', 'specs']);
  });
});
