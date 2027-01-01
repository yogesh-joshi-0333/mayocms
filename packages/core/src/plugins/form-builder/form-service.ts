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
import {
  deletePluginFile,
  isValidPluginFileName,
  putPluginFile,
  resolvePluginFile,
} from '../../server/services/plugins/plugin-files.js';
import { scanBuffer } from '../../server/services/media/av-scan.js';
import { deleteFormWebhook, enqueueFormWebhook } from './form-webhook.js';

export const FORM_FIELD_TYPES = [
  'text', 'email', 'textarea', 'select', 'phone', 'date', 'number', 'checkbox', 'radio', 'consent', 'file',
] as const;

/** Private form uploads (task 130): at most this many bytes per file field. */
export const FORM_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** At most this many file fields on one form, so one submission stays bounded. */
export const FORM_FILE_MAX_FIELDS = 5;

/**
 * File types a visitor may attach. Anything that can run or render as a page
 * (programs, scripts, HTML, SVG) is absent on purpose: uploads are private,
 * but a manager still downloads and opens them.
 */
export const FORM_FILE_EXTENSIONS = [
  'pdf', 'txt', 'csv', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'odt', 'ods', 'odp', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'zip',
] as const;

/** One uploaded file for a `file` field, as received (never a path on disk). */
export interface FormUpload {
  originalName: string;
  bytes: Buffer;
}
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

/** The private folder form uploads share, outside the public uploads folder. */
const FORM_FILES_SLUG = 'form-builder';

/**
 * The content must match the claimed type for the formats with a signature:
 * a program renamed to `.pdf` is refused, not stored for a manager to open.
 */
function contentMatchesExtension(ext: string, bytes: Buffer): boolean {
  const starts = (...prefix: number[]) => prefix.every((b, i) => bytes[i] === b);
  const text = (from: number, to: number) => bytes.subarray(from, to).toString('ascii');
  switch (ext) {
    case 'pdf': return text(0, 4) === '%PDF';
    case 'png': return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case 'jpg':
    case 'jpeg': return starts(0xff, 0xd8, 0xff);
    case 'gif': return text(0, 4) === 'GIF8';
    case 'webp': return text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP';
    // Office/OpenDocument files and zip archives are zip containers.
    case 'zip':
    case 'docx':
    case 'xlsx':
    case 'pptx':
    case 'odt':
    case 'ods':
    case 'odp': return starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06);
    // Legacy Office files are OLE compound files.
    case 'doc':
    case 'xls':
    case 'ppt': return starts(0xd0, 0xcf, 0x11, 0xe0);
    case 'rtf': return text(0, 5) === '{\\rtf';
    // Plain text: no NUL bytes and no program signature at the front.
    case 'txt':
    case 'csv': return !bytes.includes(0) && text(0, 2) !== 'MZ' && !starts(0x7f, 0x45, 0x4c, 0x46);
    default: return false;
  }
}

/**
 * Checks one upload and returns the generated private name it will be stored
 * under: `<submission>-<field>-<safe original base>.<ext>`. The visitor's name
 * is only ever a hint for the base and extension; no part of it is a path.
 */
function checkedUploadName(field: FormFieldConfig, upload: FormUpload, submissionId: string): string {
  const refuse = (why: string): never => {
    throw new FormError('VALIDATION_ERROR', `Field '${field.label}' ${why}`, 400);
  };
  if (!upload || typeof upload.originalName !== 'string' || !Buffer.isBuffer(upload.bytes)) {
    refuse('must be an uploaded file.');
  }
  if (upload.bytes.length === 0) refuse('must not be an empty file.');
  if (upload.bytes.length > FORM_FILE_MAX_BYTES) {
    refuse(`must be at most ${Math.round(FORM_FILE_MAX_BYTES / (1024 * 1024))} MB (the file is too large).`);
  }
  const baseName = upload.originalName.split(/[\\/]/).pop() ?? '';
  const dot = baseName.lastIndexOf('.');
  const ext = dot > 0 ? baseName.slice(dot + 1).toLowerCase() : '';
  if (!(FORM_FILE_EXTENSIONS as readonly string[]).includes(ext)) {
    refuse(`must be one of these file types: ${FORM_FILE_EXTENSIONS.join(', ')}.`);
  }
  if (!contentMatchesExtension(ext, upload.bytes)) {
    refuse('does not look like the file type its name claims.');
  }
  const safeBase =
    baseName
      .slice(0, dot)
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 40) || 'file';
  const name = `${submissionId}-${field.key}-${safeBase}.${ext}`;
  if (!isValidPluginFileName(name)) refuse('has a file name that cannot be stored safely.');
  return name;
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

export async function deleteForm(db: MayoDB, id: string, siteDir?: string): Promise<void> {
  const existing = await execGet(db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)));
  if (!existing) {
    throw new FormError('FORM_NOT_FOUND', 'Form not found.', 404);
  }
  // Stored uploads go with the form: a value naming its own submission is one
  // of ours (even if the field was removed from the form since), anything
  // else in the data is never treated as a file name.
  for (let offset = 0; ; offset += 1000) {
    const page = await listFormSubmissions(db, id, { limit: 1000, offset });
    if (!page.length) break;
    for (const submission of page) {
      for (const value of Object.values(submission.data)) {
        if (value.startsWith(`${submission.id}-`) && isValidPluginFileName(value)) {
          try {
            deletePluginFile(FORM_FILES_SLUG, value, siteDir);
          } catch {
            // Already gone or not ours to remove; the form still deletes.
          }
        }
      }
    }
  }
  await execRun(db.delete(forms).where(eq(forms.id, id)));
  // The form's own webhook address/secret go with it.
  await deleteFormWebhook(db, id);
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

/**
 * The stored upload behind one submission field, for a forms manager to
 * download. Null unless the submission belongs to the form, the field is a
 * file field, and the stored value is the generated name for exactly this
 * submission and field — a tampered value can never point at another file.
 */
export async function resolveFormSubmissionFile(
  db: MayoDB,
  formId: string,
  submissionId: string,
  fieldKey: string,
  siteDir?: string
): Promise<{ path: string; filename: string } | null> {
  const form = await getFormByIdOrSlug(db, formId);
  if (!form || form.id !== formId) return null;
  if (!form.fields.some((f) => f.key === fieldKey && f.type === 'file')) return null;
  const row = await execGet(
    db.select().from(formSubmissions).where(eq(formSubmissions.id, submissionId))
  );
  if (!row || row.formId !== form.id) return null;
  let data: Record<string, string>;
  try {
    data = JSON.parse(row.dataJson) as Record<string, string>;
  } catch {
    return null;
  }
  const filename = data[fieldKey];
  if (
    typeof filename !== 'string' ||
    !filename.startsWith(`${submissionId}-${fieldKey}-`) ||
    !isValidPluginFileName(filename)
  ) {
    return null;
  }
  const path = resolvePluginFile(FORM_FILES_SLUG, filename, siteDir);
  return path ? { path, filename } : null;
}

export async function submitForm(
  db: MayoDB,
  params: {
    formIdOrSlug: string;
    payload: Record<string, unknown>;
    /** Uploads for `file` fields, by field key. Stored privately, never under /uploads. */
    files?: Record<string, FormUpload | undefined>;
    /** Site folder override (tests); defaults to the running site. */
    siteDir?: string;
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

  // An upload only ever belongs to a file field of this form. One sent for a
  // text field or a field the form does not have is refused, never stored.
  const uploads = params.files ?? {};
  for (const key of Object.keys(uploads)) {
    if (uploads[key] === undefined) continue;
    const field = form.fields.find((f) => f.key === key);
    if (!field || field.type !== 'file') {
      throw new FormError(
        'VALIDATION_ERROR',
        field ? `Field '${field.label}' is not a file field.` : `Field '${key}' is not a file field of this form.`,
        400
      );
    }
  }

  // A file field used as a condition counts as answered ("yes") when a file
  // was sent for it, so another field can depend on an upload being present.
  const conditionPayload: Record<string, unknown> = { ...params.payload };
  for (const field of form.fields) {
    if (field.type === 'file' && uploads[field.key]) conditionPayload[field.key] = 'yes';
  }
  const visible = visibleFormFields(form.fields, conditionPayload);
  const submissionId = randomUUID();
  const pendingFiles: Array<{ name: string; bytes: Buffer }> = [];
  const sanitizedData: Record<string, string> = {};
  for (const field of form.fields) {
    // A field hidden by its condition is neither required nor stored: the
    // visitor never saw it, so a value sent for it is not theirs to give.
    // The same holds for an uploaded file: it is dropped, never written.
    if (!visible.has(field.key)) {
      sanitizedData[field.key] = '';
      continue;
    }
    const raw = params.payload[field.key];
    let str = raw === undefined || raw === null ? '' : String(raw).trim();
    if (field.type === 'file') {
      // A typed value is not an upload: only the file itself counts.
      if (str) {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' must be an uploaded file, not typed text.`, 400);
      }
      const upload = uploads[field.key];
      if (!upload) {
        if (field.required) {
          throw new FormError('VALIDATION_ERROR', `Field '${field.label}' is required.`, 400);
        }
        sanitizedData[field.key] = '';
        continue;
      }
      const name = checkedUploadName(field, upload, submissionId);
      if ((await scanBuffer(upload.bytes)) === 'infected') {
        throw new FormError('VALIDATION_ERROR', `Field '${field.label}' was refused by the virus scanner.`, 400);
      }
      pendingFiles.push({ name, bytes: upload.bytes });
      sanitizedData[field.key] = name;
      continue;
    }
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

  const nowIso = new Date().toISOString();

  // Files are written only after every field validated, into the private
  // folder (never /uploads, so no public address reaches them), and removed
  // again if a later file or the submission row cannot be stored.
  const storedNames: string[] = [];
  let storingFiles = true;
  try {
    for (const file of pendingFiles) {
      // Recorded before writing, so a half-written file is cleaned up too.
      // The name carries this submission's fresh id, so it cannot be an
      // earlier submission's file.
      storedNames.push(file.name);
      putPluginFile(FORM_FILES_SLUG, file.name, file.bytes.toString('base64'), params.siteDir);
    }
    storingFiles = false;
    await execRun(db.insert(formSubmissions)
      .values({
        id: submissionId,
        formId: form.id,
        dataJson: JSON.stringify(sanitizedData),
        ipAddress: params.ipAddress ?? null,
        createdAt: nowIso,
      }));
  } catch (err) {
    for (const name of storedNames) {
      try {
        deletePluginFile(FORM_FILES_SLUG, name, params.siteDir);
      } catch {
        // Best effort: the original error is the one to report.
      }
    }
    if (err instanceof FormError) throw err;
    if (storingFiles) {
      // The private store refused (its count/size caps, a symlinked folder):
      // a plain refusal for the visitor, with no server detail beyond it.
      throw new FormError('VALIDATION_ERROR', 'The uploaded file could not be stored. Please try a smaller file or contact the site owner.', 400);
    }
    throw err;
  }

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

  // The form's own signed webhook (task 130), queued for retrying delivery.
  // The submission is already stored, so a queue fault must not fail the
  // visitor; spam returned earlier and never reaches here.
  await enqueueFormWebhook(db, form.id, submissionId).catch(() => undefined);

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
