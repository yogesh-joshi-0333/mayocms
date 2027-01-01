/**
 * @module plugins/form-builder/form-service.ts
 * @description Backend service for Form Builder CRUD, validation, Honeypot spam protection,
 * and submission persistence.
 *
 * Related: TASK-603, FR-FORM-001
 */

import { randomUUID } from 'node:crypto';
import { count, desc, eq, or } from 'drizzle-orm';
import type { MayoDB } from '../../server/db/client.js';
import { execAll, execGet, execRun } from '../../server/db/async-adapter.js';
import { forms, formSubmissions } from '../../server/db/schema.js';
import { pluginEngine } from '../../server/services/plugins/plugin-engine.js';
import { getPublicSiteSettings } from '../../server/services/content/public-content-service.js';
import { formatSiteDateTime } from '../../shared/site-date.js';
import { sendMail } from '../../server/services/email/mailer.js';

export const FORM_FIELD_TYPES = [
  'text', 'email', 'textarea', 'select', 'phone', 'date', 'number', 'checkbox', 'radio', 'consent',
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export interface FormFieldConfig {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
  /** Help text shown under the label (task 130). */
  helpText?: string;
  /** Step number for a multi-step form (1-based; absent = step 1). */
  step?: number;
  /** Show/require this field only when another field has this value. */
  showIf?: { field: string; equals: string };
  /** Number fields only. */
  min?: number;
  max?: number;
}

const TRUTHY = new Set(['true', 'on', 'yes', '1']);

/**
 * A field's answer as it will be stored, for comparing a condition against it:
 * a ticked checkbox/consent is "yes" however it was sent (HTML "yes", JSON true,
 * "on"), and a number compares by value ("5.0" is 5), not by spelling.
 */
function normalizedValue(field: FormFieldConfig, raw: unknown): string {
  const str = raw === undefined || raw === null ? '' : String(raw).trim();
  if (field.type === 'checkbox' || field.type === 'consent') {
    return TRUTHY.has(str.toLowerCase()) || raw === true ? 'yes' : '';
  }
  if (field.type === 'number' && str && Number.isFinite(Number(str))) return String(Number(str));
  return str;
}

/**
 * The fields that apply to this submission. A conditional field is visible only
 * when the field it depends on is itself visible and holds the named value, so
 * a value sent for a hidden field cannot reveal (or make required) another one.
 * A condition naming a field the form does not have, or a cycle of conditions,
 * hides the field: the payload alone never proves a field was shown.
 */
export function visibleFormFields(fields: FormFieldConfig[], payload: Record<string, unknown>): Set<string> {
  const byKey = new Map<string, FormFieldConfig>();
  for (const field of fields) if (!byKey.has(field.key)) byKey.set(field.key, field);
  const memo = new Map<string, boolean>();
  const visiting = new Set<string>();
  const visible = (field: FormFieldConfig): boolean => {
    const known = memo.get(field.key);
    if (known !== undefined) return known;
    if (visiting.has(field.key)) return false;
    visiting.add(field.key);
    let result = true;
    if (field.showIf) {
      const controller = byKey.get(field.showIf.field);
      result =
        controller !== undefined &&
        visible(controller) &&
        normalizedValue(controller, payload[controller.key]) ===
          normalizedValue(controller, field.showIf.equals);
    }
    visiting.delete(field.key);
    memo.set(field.key, result);
    return result;
  };
  return new Set(fields.filter(visible).map((f) => f.key));
}

/** True when the field applies to this submission (no condition, or it matches). */
export function formFieldVisible(
  field: FormFieldConfig,
  payload: Record<string, unknown>,
  fields?: FormFieldConfig[]
): boolean {
  if (!field.showIf) return true;
  if (fields) return visibleFormFields(fields, payload).has(field.key);
  const other = payload[field.showIf.field];
  return String(other ?? '').trim() === field.showIf.equals.trim();
}

export interface FormDTO {
  id: string;
  name: string;
  slug: string;
  fields: FormFieldConfig[];
  notifyEmail: string | null;
  successMessage: string;
  createdAt: string;
  updatedAt: string;
}

export interface FormSubmissionDTO {
  id: string;
  formId: string;
  data: Record<string, string>;
  ipAddress: string | null;
  createdAt: string;
}

export class FormError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'FormError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function toFormDTO(row: typeof forms.$inferSelect): FormDTO {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    fields: JSON.parse(row.fieldsJson) as FormFieldConfig[],
    notifyEmail: row.notifyEmail,
    successMessage: row.successMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listForms(db: MayoDB): Promise<FormDTO[]> {
  const rows = await execAll(db.select().from(forms).orderBy(desc(forms.createdAt)));
  return rows.map(toFormDTO);
}

export async function getFormByIdOrSlug(db: MayoDB, idOrSlug: string): Promise<FormDTO | null> {
  const row = await execGet(db
    .select()
    .from(forms)
    .where(or(eq(forms.id, idOrSlug), eq(forms.slug, idOrSlug))));
  return row ? toFormDTO(row) : null;
}

export async function createForm(
  db: MayoDB,
  input: {
    name: string;
    slug?: string;
    fields: FormFieldConfig[];
    notifyEmail?: string;
    successMessage?: string;
  }
): Promise<FormDTO> {
  const slug =
    input.slug?.trim().toLowerCase() ||
    input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    `form-${Date.now()}`;

  const existing = await execGet(db.select({ id: forms.id }).from(forms).where(eq(forms.slug, slug)));
  if (existing) {
    throw new FormError('FORM_SLUG_EXISTS', `Form with slug '${slug}' already exists.`, 409);
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  await execRun(db.insert(forms)
    .values({
      id,
      name: input.name.trim(),
      slug,
      fieldsJson: JSON.stringify(input.fields),
      notifyEmail: input.notifyEmail?.trim() || null,
      successMessage:
        input.successMessage?.trim() || 'Thank you! Your message has been received.',
      createdAt: nowIso,
      updatedAt: nowIso,
    }));

  return (await getFormByIdOrSlug(db, id))!;
}

/** Edits a form. The slug never changes, because posts embed forms by slug. */
export async function updateForm(
  db: MayoDB,
  id: string,
  input: { name: string; fields: FormFieldConfig[]; notifyEmail?: string; successMessage?: string }
): Promise<FormDTO> {
  const existing = await execGet(db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)));
  if (!existing) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }
  await execRun(db.update(forms)
    .set({
      name: input.name.trim(),
      fieldsJson: JSON.stringify(input.fields),
      notifyEmail: input.notifyEmail?.trim() || null,
      successMessage: input.successMessage?.trim() || 'Thank you! Your message has been received.',
      updatedAt: new Date().toISOString(),
    })
    .where(eq(forms.id, id)));
  return (await getFormByIdOrSlug(db, id))!;
}

/** One CSV cell: quoted when needed, and never starting with a spreadsheet formula character. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Submissions as CSV: "Submitted at" then one column per current field (by label). */
export function submissionsToCsv(form: FormDTO, submissions: FormSubmissionDTO[]): string {
  const header = ['Submitted at', ...form.fields.map((f) => f.label)];
  const rows = submissions.map((s) => [s.createdAt, ...form.fields.map((f) => s.data[f.key] ?? '')]);
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function deleteForm(db: MayoDB, id: string): Promise<void> {
  const existing = await execGet(db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)));
  if (!existing) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }
  await execRun(db.delete(forms).where(eq(forms.id, id)));
}

export async function countFormSubmissions(db: MayoDB, formId: string): Promise<number> {
  const row = await execGet(db.select({ n: count() }).from(formSubmissions).where(eq(formSubmissions.formId, formId)));
  return Number(row?.n ?? 0);
}

export async function listFormSubmissions(
  db: MayoDB,
  formId: string,
  options: { limit?: number; offset?: number } = {}
): Promise<FormSubmissionDTO[]> {
  const rows = await execAll(db
    .select()
    .from(formSubmissions)
    .where(eq(formSubmissions.formId, formId))
    .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
    .limit(options.limit ?? 100000)
    .offset(options.offset ?? 0));

  return rows.map((r) => ({
    id: r.id,
    formId: r.formId,
    data: JSON.parse(r.dataJson) as Record<string, string>,
    ipAddress: r.ipAddress,
    createdAt: r.createdAt,
  }));
}

export async function submitForm(
  db: MayoDB,
  params: {
    formIdOrSlug: string;
    payload: Record<string, unknown>;
    ipAddress?: string;
  }
): Promise<{ submissionId: string; message: string; isSpam: boolean; data: Record<string, string> }> {
  const form = await getFormByIdOrSlug(db, params.formIdOrSlug);
  if (!form) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }

  // Honeypot spam protection: any non-empty _hp value (a bot need not send a
  // string) silently pretends success and stores/fires nothing.
  const honeypot = params.payload._hp;
  if (honeypot !== undefined && honeypot !== null && String(honeypot).trim().length > 0) {
    return {
      submissionId: 'spam-ignored',
      message: form.successMessage,
      isSpam: true,
      data: {},
    };
  }

  // A field value is one piece of text: objects/arrays used to be stored as
  // "[object Object]" / comma-joined text instead of being refused.
  for (const field of form.fields) {
    const raw = params.payload[field.key];
    if (raw !== undefined && raw !== null && typeof raw === 'object') {
      throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be a single value.`, 400);
    }
  }

  const visible = visibleFormFields(form.fields, params.payload);
  const sanitizedData: Record<string, string> = {};
  for (const field of form.fields) {
    // A field hidden by its condition is neither required nor stored: the
    // visitor never saw it, so a value sent for it is not theirs to give.
    if (!visible.has(field.key)) {
      sanitizedData[field.key] = '';
      continue;
    }
    const raw = params.payload[field.key];
    let str = raw === undefined || raw === null ? '' : String(raw).trim();
    if (field.type === 'checkbox' || field.type === 'consent') {
      str = TRUTHY.has(str.toLowerCase()) || raw === true ? 'yes' : '';
    }

    if (field.required && !str) {
      throw new FormError(
        'VALIDATION_ERROR',
        `Field '${field.label}' is required.`,
        400
      );
    }

    if (field.type === 'email' && str && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str)) {
      throw new FormError(
        'VALIDATION_ERROR',
        `Field '${field.label}' must be a valid email address.`,
        400
      );
    }

    if ((field.type === 'select' || field.type === 'radio') && str && !(field.options ?? []).includes(str)) {
      throw new FormError(
        'VALIDATION_ERROR',
        `Field '${field.label}' must be one of the listed options.`,
        400
      );
    }

    // Phone-shaped punctuation is not a number: 7 to 15 digits (15 is the
    // longest international number), however they are spaced or bracketed.
    if (field.type === 'phone' && str) {
      const digits = str.replace(/\D/g, '').length;
      if (!/^\+?[0-9][0-9\s().-]{5,19}$/.test(str) || digits < 7 || digits > 15) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be a phone number.`, 400);
      }
    }

    if (field.type === 'date' && str) {
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(str) ? new Date(`${str}T00:00:00Z`) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be a date (YYYY-MM-DD).`, 400);
      }
    }

    if (field.type === 'number' && str) {
      const n = Number(str);
      if (!Number.isFinite(n)) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be a number.`, 400);
      }
      if (field.min !== undefined && n < field.min) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be at least ${field.min}.`, 400);
      }
      if (field.max !== undefined && n > field.max) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be at most ${field.max}.`, 400);
      }
      str = String(n);
    }

    if (str.length > 10_000) {
      throw new FormError('VALIDATION_ERROR', `Field '${field.label}' is too long.`, 400);
    }

    sanitizedData[field.key] = str;
  }

  const submissionId = randomUUID();
  const nowIso = new Date().toISOString();

  await execRun(db.insert(formSubmissions)
    .values({
      id: submissionId,
      formId: form.id,
      dataJson: JSON.stringify(sanitizedData),
      ipAddress: params.ipAddress ?? null,
      createdAt: nowIso,
    }));

  if (form.notifyEmail) {
    // Never let mail delay or fail the visitor's submission.
    const lines = form.fields.map((f) => `${f.label}: ${sanitizedData[f.key] ?? ''}`);
    const site = await getPublicSiteSettings().catch(() => ({}));
    void sendMail({
      to: form.notifyEmail,
      // "Reply" in the mail program answers the visitor.
      replyTo: form.fields.filter((f) => f.type === 'email').map((f) => sanitizedData[f.key]).find(Boolean),
      subject: `New submission: ${form.name}`,
      text: [`A new response was submitted to "${form.name}".`, '', ...lines, '', `Received: ${formatSiteDateTime(nowIso, site)}`].join('\n'),
    }).catch(() => undefined);
  }

  await pluginEngine.hooks.emit('afterFormSubmit', {
    formId: form.id,
    formName: form.name,
    notifyEmail: form.notifyEmail,
    submissionId,
    data: sanitizedData,
  });

  return {
    submissionId,
    message: form.successMessage,
    isSpam: false,
    // The stored values only: hook listeners never see stray keys or _hp.
    data: sanitizedData,
  };
}
