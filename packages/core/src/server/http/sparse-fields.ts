/**
 * @module http/sparse-fields.ts
 * @description `?fields=` sparse fieldsets and `-sort` parsing for list routes that are not on
 * the shared list contract yet (task 140 remainder). Unknown names are a 422 with details,
 * matching the contract the other lists already answer with — never silently ignored.
 */

export interface FieldError {
  code: 'UNKNOWN_FIELD' | 'UNKNOWN_SORT';
  field: string;
  message: string;
  allowed: string[];
}

/** Parses `?fields=a,b`; absent/empty means "all fields" (null). `required` is always kept. */
export function parseFields(
  raw: unknown,
  allowed: readonly string[],
  required?: string
): { fields: string[] | null; error?: FieldError } {
  if (raw === undefined || raw === '') return { fields: null };
  if (typeof raw !== 'string') {
    return { fields: null, error: { code: 'UNKNOWN_FIELD', field: 'fields', message: 'fields must be a comma-separated list.', allowed: [...allowed] } };
  }
  const names = raw.split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = names.find((n) => !allowed.includes(n));
  if (unknown) {
    return {
      fields: null,
      error: { code: 'UNKNOWN_FIELD', field: unknown, message: `Unknown field '${unknown}'.`, allowed: [...allowed] },
    };
  }
  const fields = [...new Set(names)];
  if (required && !fields.includes(required)) fields.unshift(required);
  return { fields };
}

/** Keeps only `fields` of each item (all of it when fields is null). */
export function applyFields<T extends Record<string, unknown>>(items: T[], fields: string[] | null): Array<Record<string, unknown>> {
  if (!fields) return items;
  return items.map((item) => Object.fromEntries(fields.filter((f) => f in item).map((f) => [f, item[f]])));
}

/** Parses `?sort=name` / `?sort=-name` / `?sort=+name` against a whitelist. */
export function parseSort(
  raw: unknown,
  allowed: readonly string[]
): { sort: string | null; descending: boolean; error?: FieldError } {
  if (raw === undefined || raw === '') return { sort: null, descending: false };
  if (typeof raw !== 'string') {
    return { sort: null, descending: false, error: { code: 'UNKNOWN_SORT', field: 'sort', message: 'sort must be a field name.', allowed: [...allowed] } };
  }
  const descending = raw.startsWith('-');
  const name = raw.replace(/^[+-]/, '');
  if (!allowed.includes(name)) {
    return {
      sort: null,
      descending: false,
      error: { code: 'UNKNOWN_SORT', field: name, message: `Unknown sort '${name}'.`, allowed: [...allowed] },
    };
  }
  return { sort: name, descending };
}
