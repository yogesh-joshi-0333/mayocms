/**
 * @module services/schema/field-validator.ts
 * @description Validates and serializes/deserializes dynamic Custom Field values
 * against a Custom Post Type's field definitions.
 *
 * Related: TASK-302, FR-CPT-002, modules/schema-and-post-types.md
 */

import type { CustomFieldDefinitionRow } from '../../db/schema.js';

export interface FieldValidationIssue {
  fieldKey: string;
  message: string;
}

export interface ValidatedFieldEntry {
  fieldDefinitionId: string;
  fieldKey: string;
  serializedValue: string | null;
}

function parseSelectOptions(optionsJson: string | null): string[] {
  if (!optionsJson) return [];
  try {
    const parsed = JSON.parse(optionsJson) as unknown;
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

/**
 * Validates incoming customFields object against the post type's field definitions.
 */
export function validateCustomFields(
  definitions: CustomFieldDefinitionRow[],
  input: Record<string, unknown> | undefined
): { valid: true; entries: ValidatedFieldEntry[] } | { valid: false; issues: FieldValidationIssue[] } {
  const payload = input ?? {};
  const issues: FieldValidationIssue[] = [];
  const entries: ValidatedFieldEntry[] = [];

  for (const def of definitions) {
    const raw = payload[def.fieldKey];
    const isEmpty = raw === undefined || raw === null || raw === '';

    if (isEmpty) {
      if (def.isRequired) {
        issues.push({
          fieldKey: def.fieldKey,
          message: `Field '${def.fieldLabel}' is required.`,
        });
      } else if (def.defaultValue !== null && def.defaultValue !== undefined) {
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: def.defaultValue,
        });
      }
      continue;
    }

    switch (def.fieldType) {
      case 'text':
      case 'textarea':
      case 'image': {
        if (typeof raw !== 'string') {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a string.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: raw,
        });
        break;
      }

      case 'number': {
        const num = typeof raw === 'number' ? raw : Number(raw);
        if (typeof raw === 'boolean' || Number.isNaN(num) || !Number.isFinite(num)) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a valid number.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: String(num),
        });
        break;
      }

      case 'boolean': {
        if (typeof raw !== 'boolean' && raw !== 'true' && raw !== 'false') {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a boolean.`,
          });
          break;
        }
        const boolVal = raw === true || raw === 'true';
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: boolVal ? 'true' : 'false',
        });
        break;
      }

      case 'date': {
        if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a valid date string.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: raw,
        });
        break;
      }

      case 'select': {
        const strVal = String(raw);
        const allowed = parseSelectOptions(def.optionsJson);
        if (allowed.length > 0 && !allowed.includes(strVal)) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be one of: ${allowed.join(', ')}.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: strVal,
        });
        break;
      }
    }
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }
  return { valid: true, entries };
}

/**
 * Casts a stored string value back to its native JS type based on fieldType.
 */
export function deserializeFieldValue(
  fieldType: CustomFieldDefinitionRow['fieldType'],
  rawValue: string | null
): unknown {
  if (rawValue === null) return null;

  switch (fieldType) {
    case 'number': {
      const n = Number(rawValue);
      return Number.isNaN(n) ? rawValue : n;
    }
    case 'boolean':
      return rawValue === 'true';
    default:
      return rawValue;
  }
}
