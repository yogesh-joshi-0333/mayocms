/**
 * @module admin/setup/setup-draft.ts
 * @description Keeps the setup wizard's safe fields in sessionStorage so a
 * reload does not lose everything typed (U25). Secrets are never stored:
 * the admin password, the setup code and the database URL (it carries a
 * password) are always left out and must be typed again.
 */
import type { SetupFormData } from './types';

export const SETUP_DRAFT_KEY = 'mayo:setup-draft';

const SAFE_FIELDS = [
  'databaseType', 'siteTitle', 'tagline', 'timezone', 'adminUsername',
  'adminEmail', 'brandName', 'primaryColor', 'logoUrl', 'telemetry', 'siteKind',
] as const;

export function serializeSetupDraft(step: number, form: SetupFormData): string {
  const safe: Record<string, unknown> = {};
  for (const field of SAFE_FIELDS) safe[field] = form[field];
  return JSON.stringify({ step, form: safe });
}

export function parseSetupDraft(
  raw: string | null,
  initial: SetupFormData,
): { step: number; form: SetupFormData } | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { step?: unknown; form?: Record<string, unknown> } | null;
    if (!value || typeof value.step !== 'number' || value.step < 1 || value.step > 5 || !value.form) return null;
    const form: SetupFormData = { ...initial, adminPassword: '', confirmPassword: '', setupCode: '', databaseUrl: '' };
    for (const field of SAFE_FIELDS) {
      const v = value.form[field];
      if (typeof v === typeof initial[field]) {
        (form as unknown as Record<string, unknown>)[field] = v;
      }
    }
    if (!['sqlite', 'postgres', 'mysql'].includes(form.databaseType)) form.databaseType = 'sqlite';
    return { step: value.step, form };
  } catch {
    return null;
  }
}
