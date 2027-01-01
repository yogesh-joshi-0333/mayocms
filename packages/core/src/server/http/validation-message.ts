/**
 * Plain-words message for a refused form (QA U18): names the field and the rule, instead of a bare
 * "Invalid input". The full list still goes in `details` for the API.
 */
import type { ZodIssue } from 'zod';

const LABELS: Record<string, string> = {
  username: 'Username',
  email: 'Email',
  displayName: 'Display name',
  password: 'Password',
  siteTitle: 'Site title',
  timezone: 'Time zone',
  authorName: 'Name',
  authorEmail: 'Email',
  authorUrl: 'Website',
};

/** Caller-controlled text (a field name, an unknown key) shown back safely and briefly. */
function shown(text: string, max = 180): string {
  return text.replace(/[^\x20-\x7e]/g, '?').slice(0, max);
}

function label(path: ReadonlyArray<PropertyKey>): string {
  const key = String(path[path.length - 1] ?? '');
  if (!key || /^\d+$/.test(key)) return 'The form';
  const named = LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  return shown(named, 60);
}

const TYPE_WORDS: Record<string, string> = {
  string: 'text',
  number: 'a number',
  boolean: 'yes or no',
  array: 'a list',
  object: 'a set of fields',
  date: 'a date',
};

/** `name` is for a value checked on its own, which has no field name. */
export function plainIssueMessage(issue: ZodIssue, name?: string): string {
  if (!issue || typeof issue !== 'object') return 'The form: check the values and try again.';
  const who = name ?? label(Array.isArray(issue.path) ? issue.path : []);
  const i = issue as ZodIssue & {
    origin?: string;
    minimum?: number | bigint;
    maximum?: number | bigint;
    format?: string;
    expected?: string;
    keys?: string[];
    values?: unknown[];
  };
  if (issue.code === 'unrecognized_keys') return `Unknown field: ${shown((i.keys ?? []).join(', '))}.`;
  if (issue.code === 'invalid_value' && i.values?.length && /^Invalid/.test(issue.message)) {
    return `${who} must be one of: ${shown(i.values.join(', '), 300)}.`;
  }
  if (issue.code === 'too_small') {
    if (i.origin === 'string') {
      return Number(i.minimum) <= 1 ? `${who} is required.` : `${who} must be at least ${i.minimum} characters.`;
    }
    if (i.origin === 'array' || i.origin === 'set') return `${who} must have at least ${i.minimum} items.`;
    if (i.origin === 'number' || i.origin === 'bigint') return `${who} must be at least ${i.minimum}.`;
  }
  if (issue.code === 'too_big') {
    if (i.origin === 'string') return `${who} must be at most ${i.maximum} characters.`;
    if (i.origin === 'array' || i.origin === 'set') return `${who} must have at most ${i.maximum} items.`;
    if (i.origin === 'number' || i.origin === 'bigint') return `${who} must be at most ${i.maximum}.`;
  }
  if (issue.code === 'invalid_format' && i.format === 'email') return `${who}: enter a valid email address, like name@example.com.`;
  if (issue.code === 'invalid_type') {
    // Present but the wrong kind of value is not "required": say what was expected.
    if (/received undefined/.test(issue.message)) return `${who} is required.`;
    const word = i.expected ? TYPE_WORDS[i.expected] : undefined;
    return word ? `${who} must be ${word}.` : `${who} has the wrong kind of value.`;
  }
  if (issue.code === 'invalid_format' && /^Invalid string/.test(issue.message)) return `${who} has the wrong format.`;
  const message = typeof issue.message === 'string' ? shown(issue.message) : '';
  if (!message || message === 'Invalid input') return `${who}: check the value and try again.`;
  if (name) return message;
  return /^[A-Z]/.test(message) && !/^Invalid/.test(message) ? message : `${who}: ${message}`;
}

export function plainValidationMessage(issues: readonly ZodIssue[], fallback: string): string {
  const first = Array.isArray(issues) ? issues[0] : undefined;
  return first ? plainIssueMessage(first) : fallback;
}
