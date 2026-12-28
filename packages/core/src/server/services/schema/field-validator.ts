/**
 * @module services/schema/field-validator.ts
 * @description Validates and serializes/deserializes dynamic Custom Field values
 * against a Custom Post Type's field definitions.
 *
 * Related: TASK-302, FR-CPT-002, modules/schema-and-post-types.md
 */

import type { CustomFieldDefinitionRow } from '../../db/schema.js';
import { checkJsonSize } from '../shared/json-size.js';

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

      case 'multiselect': {
        if (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string')) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be an array of strings.`,
          });
          break;
        }
        const allowed = parseSelectOptions(def.optionsJson);
        if (allowed.length > 0 && raw.some((v) => !allowed.includes(v))) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' contains invalid option(s). Allowed: ${allowed.join(', ')}.`,
          });
          break;
        }
        if (def.isRequired && raw.length === 0) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' requires at least one selection.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: JSON.stringify(raw),
        });
        break;
      }

      case 'media': {
        if (typeof raw !== 'string' || !raw.trim()) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a media asset ID string.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: raw.trim(),
        });
        break;
      }

      case 'relation': {
        const isSingle = typeof raw === 'string' && raw.trim().length > 0;
        const isMulti = Array.isArray(raw) && raw.every((v) => typeof v === 'string' && v.trim().length > 0);
        if (!isSingle && !isMulti) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a post ID or array of post IDs.`,
          });
          break;
        }
        if (def.isRequired && isMulti && raw.length === 0) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' requires at least one related post.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: isMulti ? JSON.stringify(raw) : JSON.stringify(String(raw).trim()),
        });
        break;
      }

      case 'repeater': {
        if (
          !Array.isArray(raw) ||
          raw.length > 200 ||
          raw.some((item) => !item || typeof item !== 'object' || Array.isArray(item))
        ) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be an array of objects (max 200 items).`,
          });
          break;
        }
        if (def.isRequired && raw.length === 0) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' requires at least one repeater item.`,
          });
          break;
        }
        // Measured iteratively: JSON.stringify overflows the stack on deeply nested items.
        if (!checkJsonSize(raw, { maxChars: 2_000_000 }).ok) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' is too large or nested too deeply.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: JSON.stringify(raw),
        });
        break;
      }

      case 'json': {
        if (typeof raw !== 'object' || raw === null) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a JSON object or array.`,
          });
          break;
        }
        // Measured iteratively: JSON.stringify overflows the stack on a deeply nested value.
        if (!checkJsonSize(raw, { maxChars: 2_000_000 }).ok) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' is too large or nested too deeply.`,
          });
          break;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: JSON.stringify(raw),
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
    case 'multiselect':
    case 'relation':
    case 'repeater':
    case 'json': {
      try {
        return JSON.parse(rawValue) as unknown;
      } catch {
        return rawValue;
      }
    }
    default:
      return rawValue;
  }
}
