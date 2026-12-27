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

export interface FormFieldConfig {
  key: string;
  label: string;
  type: 'text' | 'email' | 'textarea' | 'select';
  required: boolean;
  placeholder?: string;
  options?: string[];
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
): Promise<{ submissionId: string; message: string; isSpam: boolean }> {
  const form = await getFormByIdOrSlug(db, params.formIdOrSlug);
  if (!form) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }

  // Honeypot spam protection: if _hp hidden field is non-empty, silently pretend success
  const honeypot = params.payload._hp;
  if (typeof honeypot === 'string' && honeypot.trim().length > 0) {
    return {
      submissionId: 'spam-ignored',
      message: form.successMessage,
      isSpam: true,
    };
  }

  const sanitizedData: Record<string, string> = {};
  for (const field of form.fields) {
    const raw = params.payload[field.key];
    const str = raw === undefined || raw === null ? '' : String(raw).trim();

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

    if (field.type === 'select' && str && !(field.options ?? []).includes(str)) {
      throw new FormError(
        'VALIDATION_ERROR',
        `Field '${field.label}' must be one of the listed options.`,
        400
      );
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
  };
}
