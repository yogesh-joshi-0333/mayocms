/**
 * @module plugins/form-builder/form-service.ts
 * @description Backend service for Form Builder CRUD, validation, Honeypot spam protection,
 * and submission persistence.
 *
 * Related: TASK-603, FR-FORM-001
 */

import { randomUUID } from 'node:crypto';
import { desc, eq, or } from 'drizzle-orm';
import type { AstroPressDB } from '../../server/db/client.js';
import { forms, formSubmissions } from '../../server/db/schema.js';
import { pluginEngine } from '../../server/services/plugins/plugin-engine.js';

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

export function listForms(db: AstroPressDB): FormDTO[] {
  const rows = db.select().from(forms).orderBy(desc(forms.createdAt)).all();
  return rows.map(toFormDTO);
}

export function getFormByIdOrSlug(db: AstroPressDB, idOrSlug: string): FormDTO | null {
  const row = db
    .select()
    .from(forms)
    .where(or(eq(forms.id, idOrSlug), eq(forms.slug, idOrSlug)))
    .get();
  return row ? toFormDTO(row) : null;
}

export function createForm(
  db: AstroPressDB,
  input: {
    name: string;
    slug?: string;
    fields: FormFieldConfig[];
    notifyEmail?: string;
    successMessage?: string;
  }
): FormDTO {
  const slug =
    input.slug?.trim().toLowerCase() ||
    input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    `form-${Date.now()}`;

  const existing = db.select({ id: forms.id }).from(forms).where(eq(forms.slug, slug)).get();
  if (existing) {
    throw new FormError('FORM_SLUG_EXISTS', `Form with slug '${slug}' already exists.`, 409);
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  db.insert(forms)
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
    })
    .run();

  return getFormByIdOrSlug(db, id)!;
}

export function deleteForm(db: AstroPressDB, id: string): void {
  const existing = db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).get();
  if (!existing) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }
  db.delete(forms).where(eq(forms.id, id)).run();
}

export function listFormSubmissions(db: AstroPressDB, formId: string): FormSubmissionDTO[] {
  const rows = db
    .select()
    .from(formSubmissions)
    .where(eq(formSubmissions.formId, formId))
    .orderBy(desc(formSubmissions.createdAt))
    .all();

  return rows.map((r) => ({
    id: r.id,
    formId: r.formId,
    data: JSON.parse(r.dataJson) as Record<string, string>,
    ipAddress: r.ipAddress,
    createdAt: r.createdAt,
  }));
}

export async function submitForm(
  db: AstroPressDB,
  params: {
    formIdOrSlug: string;
    payload: Record<string, unknown>;
    ipAddress?: string;
  }
): Promise<{ submissionId: string; message: string; isSpam: boolean }> {
  const form = getFormByIdOrSlug(db, params.formIdOrSlug);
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

    sanitizedData[field.key] = str;
  }

  const submissionId = randomUUID();
  const nowIso = new Date().toISOString();

  db.insert(formSubmissions)
    .values({
      id: submissionId,
      formId: form.id,
      dataJson: JSON.stringify(sanitizedData),
      ipAddress: params.ipAddress ?? null,
      createdAt: nowIso,
    })
    .run();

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
