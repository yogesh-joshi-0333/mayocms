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
};

function label(path: ReadonlyArray<PropertyKey>): string {
  const key = String(path[path.length - 1] ?? '');
  return LABELS[key] ?? (key ? key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()) : 'The form');
}

export function plainIssueMessage(issue: ZodIssue): string {
  const who = label(issue.path);
  const i = issue as ZodIssue & { origin?: string; minimum?: number | bigint; maximum?: number | bigint; format?: string };
  if (issue.code === 'too_small' && i.origin === 'string') {
    return Number(i.minimum) <= 1 ? `${who} is required.` : `${who} must be at least ${i.minimum} characters.`;
  }
  if (issue.code === 'too_big' && i.origin === 'string') return `${who} must be at most ${i.maximum} characters.`;
  if (issue.code === 'invalid_format' && i.format === 'email') return `${who}: enter a valid email address, like name@example.com.`;
  if (issue.code === 'invalid_type') return `${who} is required.`;
  return /^[A-Z]/.test(issue.message) && !/^Invalid/.test(issue.message) ? issue.message : `${who}: ${issue.message}`;
}

export function plainValidationMessage(issues: readonly ZodIssue[], fallback: string): string {
  return issues[0] ? plainIssueMessage(issues[0]) : fallback;
}
