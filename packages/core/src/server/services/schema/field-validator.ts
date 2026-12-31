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

const FIELD_TYPES = new Set(['text', 'textarea', 'image', 'number', 'boolean', 'date', 'select', 'multiselect', 'media', 'relation', 'repeater', 'json']);
const MAX_TEXT = 100_000;
const MAX_LIST = 100;

/** The options of a select field, or null when the stored definition is damaged (then nothing is accepted). */
function parseSelectOptions(optionsJson: string | null): string[] | null {
  if (!optionsJson) return null;
  try {
    const parsed = JSON.parse(optionsJson) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 500) return null;
    if (parsed.some((v) => typeof v !== 'string' || v === '' || v.length > 500)) return null;
    return new Set(parsed).size === parsed.length ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

/** A real ISO calendar date, or date-time with Z or an offset. `2027-02-30` and `Jan 1 2027` are not dates here. */
function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (!match) return false;
  const [, y, mo, d, h, mi, sec] = match;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) return false;
  return h === undefined || (Number(h) <= 23 && Number(mi) <= 59 && (sec === undefined || Number(sec) <= 59));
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
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, issues: [{ fieldKey: '', message: 'Custom fields must be an object.' }] };
  }
  const seenKeys = new Set<string>();
  for (const def of definitions) {
    if (seenKeys.has(def.fieldKey)) issues.push({ fieldKey: def.fieldKey, message: `Field '${def.fieldLabel}' is defined twice.` });
    seenKeys.add(def.fieldKey);
  }
  // An unknown key is a typo that would silently lose the value: name it instead.
  for (const key of Object.keys(payload)) {
    if (!seenKeys.has(key)) issues.push({ fieldKey: key, message: `Unknown custom field '${key}'.` });
  }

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
        // A stored default that no longer fits the field is not written back as a value.
        const options = def.fieldType === 'select' ? parseSelectOptions(def.optionsJson) : undefined;
        if (options !== undefined && (!options || !options.includes(def.defaultValue))) {
          issues.push({ fieldKey: def.fieldKey, message: `Field '${def.fieldLabel}' has a default that is not one of its options.` });
          continue;
        }
        entries.push({
          fieldDefinitionId: def.id,
          fieldKey: def.fieldKey,
          serializedValue: def.defaultValue,
        });
      }
      continue;
    }

    if (!FIELD_TYPES.has(def.fieldType)) {
      issues.push({ fieldKey: def.fieldKey, message: `Field '${def.fieldLabel}' has an unknown type.` });
      continue;
    }
    switch (def.fieldType) {
      case 'text':
      case 'textarea':
      case 'image': {
        if (typeof raw !== 'string' || raw.length > MAX_TEXT) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be a string of at most ${MAX_TEXT} characters.`,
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
        const num =
          typeof raw === 'number' ? raw : typeof raw === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
        if (Number.isNaN(num) || !Number.isFinite(num)) {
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
        if (typeof raw !== 'string' || !isIsoDate(raw)) {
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
        const allowed = parseSelectOptions(def.optionsJson);
        if (typeof raw !== 'string' || !allowed || !allowed.includes(raw)) {
          issues.push({
            fieldKey: def.fieldKey,
            message: allowed ? `Field '${def.fieldLabel}' must be one of: ${allowed.join(', ')}.` : `Field '${def.fieldLabel}' has no valid options.`,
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

      case 'multiselect': {
        if (!Array.isArray(raw) || raw.length > MAX_LIST || raw.some((v) => typeof v !== 'string') || new Set(raw).size !== raw.length) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' must be an array of at most ${MAX_LIST} different strings.`,
          });
          break;
        }
        const allowed = parseSelectOptions(def.optionsJson);
        if (!allowed || raw.some((v) => !allowed.includes(v))) {
          issues.push({
            fieldKey: def.fieldKey,
            message: `Field '${def.fieldLabel}' contains invalid option(s).`,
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
        if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 255 || /[\s\u0000-\u001f\u007f]/.test(raw.trim())) {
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
        const isSingle = typeof raw === 'string' && raw.trim().length > 0 && raw.trim().length <= 255;
        const trimmed = Array.isArray(raw) ? raw.map((v) => (typeof v === 'string' ? v.trim() : v)) : [];
        const isMulti =
          Array.isArray(raw) &&
          raw.length <= MAX_LIST &&
          trimmed.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 255) &&
          new Set(trimmed).size === trimmed.length;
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
          serializedValue: isMulti ? JSON.stringify(trimmed) : JSON.stringify(String(raw).trim()),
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
      return rawValue.trim() === '' || !Number.isFinite(n) ? rawValue : n;
    }
    case 'boolean':
      return rawValue === 'true' ? true : rawValue === 'false' ? false : rawValue;
    case 'multiselect':
    case 'repeater': {
      try {
        const parsed = JSON.parse(rawValue) as unknown;
        return Array.isArray(parsed) ? parsed : rawValue;
      } catch {
        return rawValue;
      }
    }
    case 'relation':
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
