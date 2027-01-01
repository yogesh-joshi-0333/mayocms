/**
 * @module plugins/form-builder/form-webhook.ts
 * @description A form's own signed webhook (task 130): the owner names one
 * address per form and every real submission is sent there, signed like
 * other Mayo webhooks (`X-Mayo-Signature-256`, HMAC-SHA256 over
 * `<timestamp>.<body>`), through the background job queue so a busy receiver
 * is retried instead of delaying the visitor.
 *
 * The address and secret live in `site_settings` under `form_webhook:<id>`
 * (`isPublic: false`, like other per-item working state), so no new table is
 * needed on any database. The secret is sealed when `MAYO_SECRET_KEY` is set
 * and is never returned by the API after it is set (a generated one is shown
 * once), never put in the queued job, and never sent to the public form read.
 * Unlike the site-wide `form_submitted` webhook event (ids only), this
 * endpoint is chosen by the owner for this one form, so it receives the
 * answers; uploaded files are named, never attached or linked.
 */

import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../server/db/client.js';
import { execGet, execRun } from '../../server/db/async-adapter.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from '../../server/services/ai/secret-box.js';
import { enqueueJob } from '../../server/services/jobs/job-queue.js';
import { pinnedRequest, resolvePublicAddress } from '../../server/services/plugins/plugin-http.js';
import {
  signWebhookPayload,
  validateWebhookUrl,
  WEBHOOK_MAX_ATTEMPTS,
} from '../../server/services/webhooks/webhook-service.js';

export const FORM_WEBHOOK_JOB = 'form:webhook-deliver';

export class FormWebhookError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'FormWebhookError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface StoredConfig {
  url: string;
  /** `enc1:` + sealed box when MAYO_SECRET_KEY is set, otherwise the plain secret (as webhooks do). */
  secret: string;
}

const keyFor = (formId: string) => `form_webhook:${formId}`;
const sealPurpose = (formId: string) => `form-webhook-secret:${formId}`;
const SEALED = 'enc1:';

function seal(formId: string, plain: string): string {
  return secretKeyConfigured() ? SEALED + encryptSecret(plain, sealPurpose(formId)) : plain;
}

function open(formId: string, stored: string): string {
  if (!stored.startsWith(SEALED)) return stored;
  try {
    return decryptSecret(stored.slice(SEALED.length), sealPurpose(formId));
  } catch {
    throw new FormWebhookError(
      'FORM_WEBHOOK_SECRET_UNREADABLE',
      'The stored form webhook secret cannot be decrypted (MAYO_SECRET_KEY changed?). Set the webhook secret again.',
      500,
    );
  }
}

async function readConfig(db: MayoDB, formId: string): Promise<StoredConfig | null> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, keyFor(formId))));
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<StoredConfig>;
    return typeof parsed.url === 'string' && parsed.url && typeof parsed.secret === 'string' && parsed.secret
      ? { url: parsed.url, secret: parsed.secret }
      : null;
  } catch {
    return null;
  }
}

export interface FormWebhookDTO {
  webhookUrl: string | null;
  webhookSecretSet: boolean;
  /** Only when Mayo generated the secret: shown once, never readable again. */
  webhookSecret?: string;
}

/** The form's webhook as a manager may see it: the address, never the secret. */
export async function getFormWebhook(db: MayoDB, formId: string): Promise<FormWebhookDTO> {
  const config = await readConfig(db, formId);
  return { webhookUrl: config?.url ?? null, webhookSecretSet: config !== null };
}

/**
 * Sets (or, with an empty address, removes) a form's webhook. A secret given
 * here replaces the old one; without one the existing secret is kept, and a
 * first webhook gets a generated secret returned once. The address passes
 * the same SSRF checks as site-wide webhooks.
 */
export async function setFormWebhook(
  db: MayoDB,
  formId: string,
  input: { url: string; secret?: string },
  urlOptions?: { allowPrivate?: boolean },
): Promise<FormWebhookDTO> {
  const { forms, siteSettings } = schemaFor(db);
  const form = await execGet(db.select({ id: forms.id }).from(forms).where(eq(forms.id, formId)));
  if (!form) throw new FormWebhookError('FORM_NOT_FOUND', 'Form not found.', 404);

  const url = input.url.trim();
  if (!url) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, keyFor(formId))));
    return { webhookUrl: null, webhookSecretSet: false };
  }
  const given = input.secret?.trim();
  if (given !== undefined && given !== '' && (given.length < 16 || given.length > 200)) {
    throw new FormWebhookError('VALIDATION_ERROR', 'The webhook secret must be 16 to 200 characters.');
  }
  await validateWebhookUrl(url, urlOptions);
  const existing = await readConfig(db, formId);
  let generated: string | undefined;
  let secret: string;
  if (given) {
    secret = seal(formId, given);
  } else if (existing) {
    secret = existing.secret;
  } else {
    generated = randomBytes(24).toString('hex');
    secret = seal(formId, generated);
  }
  const value = JSON.stringify({ url, secret } satisfies StoredConfig);
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: keyFor(formId), value, isPublic: false, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt: new Date().toISOString() } }),
  );
  return { webhookUrl: url, webhookSecretSet: true, ...(generated ? { webhookSecret: generated } : {}) };
}

/** Removes a form's webhook config (the form itself is being deleted). */
export async function deleteFormWebhook(db: MayoDB, formId: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, keyFor(formId))));
}

/**
 * Queues the delivery for one stored submission, when the form has a
 * webhook. The job carries only the two ids: the answers and the secret are
 * read again at delivery time, so removing the webhook (or erasing the
 * submission) before a retry really stops the send.
 */
export async function enqueueFormWebhook(db: MayoDB, formId: string, submissionId: string): Promise<boolean> {
  if (!(await readConfig(db, formId))) return false;
  await enqueueJob(db, {
    type: FORM_WEBHOOK_JOB,
    payload: { formId, submissionId },
    maxAttempts: WEBHOOK_MAX_ATTEMPTS,
    uniqueKey: `form-webhook:${submissionId}`,
  });
  return true;
}

/**
 * Sends one submission to the form's webhook, signed. Returns 'skipped' when
 * there is nothing to send any more (webhook removed, form or submission
 * gone); throws on a non-2xx answer or a network fault so the job retries.
 */
export async function deliverFormWebhook(
  db: MayoDB,
  formId: string,
  submissionId: string,
  options: { fetchFn?: typeof fetch; allowPrivate?: boolean } = {},
): Promise<'delivered' | 'skipped'> {
  const config = await readConfig(db, formId);
  if (!config) return 'skipped';
  const { forms, formSubmissions } = schemaFor(db);
  const form = await execGet(db.select().from(forms).where(eq(forms.id, formId)));
  const submission = await execGet(db.select().from(formSubmissions).where(eq(formSubmissions.id, submissionId)));
  if (!form || !submission || submission.formId !== formId) return 'skipped';

  let fields: Record<string, string> = {};
  try {
    const parsed = JSON.parse(submission.dataJson) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fields = Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v : String(v ?? '')]),
      );
    }
  } catch {
    fields = {};
  }

  await validateWebhookUrl(config.url, { allowPrivate: options.allowPrivate });
  const body = JSON.stringify({
    id: submissionId,
    event: 'form_submitted',
    timestamp: new Date().toISOString(),
    data: { formId: form.id, formSlug: form.slug, formName: form.name, submissionId, fields },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mayo-Webhooks/1.0',
    'X-Mayo-Event': 'form_submitted',
    'X-Mayo-Delivery': submissionId,
    'X-Mayo-Timestamp': timestamp,
    'X-Mayo-Signature-256': signWebhookPayload(open(formId, config.secret), timestamp, body),
  };

  let status: number;
  if (options.fetchFn || options.allowPrivate) {
    // Tests and explicitly allowed private targets: plain fetch, no redirects.
    const res = await (options.fetchFn ?? fetch)(config.url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
    await res.text().catch(() => '');
  } else {
    // Connect to the address that was just checked (no second DNS lookup),
    // as site-wide webhook delivery does.
    const target = new URL(config.url);
    const pinned = await resolvePublicAddress(target.hostname);
    const res = await pinnedRequest(target, pinned, {
      method: 'POST',
      headers,
      body,
      timeoutMs: 10_000,
      deadlineMs: 10_000,
      maxBytes: 64 * 1024,
      truncate: true,
    });
    status = res.status;
  }
  if (status < 200 || status >= 300) {
    throw new Error(`Form webhook endpoint returned HTTP ${status}`);
  }
  return 'delivered';
}
