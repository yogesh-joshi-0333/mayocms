/**
 * @module services/webhooks/webhook-service.ts
 * @description Event-driven webhook subscriptions, HMAC-SHA256 payload signing,
 * SSRF-safe URL validation, delivery logging, and background job dispatch.
 */

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { and, asc, count, desc, eq, inArray, like, lt, or, sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { siteSettings, webhookDeliveries, webhooks, backgroundJobs } from '../../db/schema.js';
import { recordAudit } from '../audit/audit-log-service.js';
import { setPluginNotice } from '../plugins/plugin-notices.js';
import { enqueueJob, redactPayload } from '../jobs/job-queue.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from '../ai/secret-box.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { isPrivateOrReservedIp, pinnedRequest, resolvePublicAddress } from '../plugins/plugin-http.js';

export const SUPPORTED_WEBHOOK_EVENTS = [
  'save_post',
  'transition_post_status',
  'deleted_post',
  'record_created',
  'record_updated',
  'record_deleted',
  'wp_login',
  'user_register',
  'add_attachment',
  'activated_plugin',
  'deactivated_plugin',
  'comment_post',
  'form_submitted',
  'wp_logout',
  'switch_theme',
  // Core hooks that already fire elsewhere (task 145). Deliberately not
  // bridged: privacy_erase (carries an email), page_view (per-visit volume),
  // wp_login_failed (sign-in noise), job_failed (a failing webhook job could
  // re-trigger itself) and before_delete_post (awaited, pre-delete).
  'created_term',
  'delete_term',
  'transition_comment_status',
  'delete_comment',
  'edit_comment',
  'profile_update',
  'set_user_role',
  'delete_user',
  'password_reset',
  'delete_attachment',
  'updated_option',
  'webhook:test',
  '*',
] as const;

/** Versioned event registry (task 146): payload `data` fields per event. Bump the version when a shape changes. */
export const WEBHOOK_EVENT_REGISTRY_VERSION = 1;
export const WEBHOOK_EVENT_REGISTRY: Array<{ event: string; description: string; dataFields: string[]; note?: string }> = [
  { event: 'save_post', description: 'A post or page was created or updated.', dataFields: ['postId', 'postTypeSlug', 'title', 'status', 'isNew', 'actorId', 'source'] },
  { event: 'transition_post_status', description: 'A post changed status.', dataFields: ['postId', 'postTypeSlug', 'oldStatus', 'newStatus', 'actorId', 'source'] },
  { event: 'deleted_post', description: 'A post was deleted.', dataFields: ['postId', 'postTypeSlug'] },
  { event: 'record_created', description: 'A model record was created (ids only).', dataFields: ['model', 'id', 'ownerId'] },
  { event: 'record_updated', description: 'A model record was updated (ids only).', dataFields: ['model', 'id', 'ownerId'] },
  { event: 'record_deleted', description: 'A model record was deleted (ids only).', dataFields: ['model', 'id', 'ownerId'] },
  { event: 'wp_login', description: 'A user signed in.', dataFields: ['userId', 'username', 'ipAddress'], note: 'Contains the sign-in IP address.' },
  { event: 'wp_logout', description: 'A user signed out.', dataFields: ['userId'] },
  { event: 'user_register', description: 'A user account was created.', dataFields: ['userId', 'username', 'email', 'roleId'], note: 'Contains the account email address.' },
  { event: 'add_attachment', description: 'A media file was uploaded.', dataFields: ['mediaId', 'fileName', 'mimeType', 'uploadedBy'] },
  { event: 'activated_plugin', description: 'A plugin was switched on.', dataFields: ['slug', 'isBuiltin'] },
  { event: 'deactivated_plugin', description: 'A plugin was switched off.', dataFields: ['slug', 'isBuiltin'] },
  { event: 'comment_post', description: 'A comment was posted.', dataFields: ['commentId', 'postId', 'status', 'authorName', 'userId', 'parentId', 'content'], note: 'Contains the comment text and author name.' },
  { event: 'form_submitted', description: 'A form was submitted.', dataFields: ['form', 'submissionId'], note: 'Visitor-typed fields are never sent; read the submission through the admin API.' },
  { event: 'switch_theme', description: 'The active theme changed.', dataFields: ['slug', 'name'] },
  { event: 'created_term', description: 'A category, tag or other term was created.', dataFields: ['termId', 'taxonomy', 'slug', 'name', 'parentId'] },
  { event: 'delete_term', description: 'A category, tag or other term was deleted.', dataFields: ['termId', 'taxonomy', 'slug', 'name', 'parentId'] },
  { event: 'transition_comment_status', description: 'A comment changed status (approved, pending, spam, trash).', dataFields: ['commentId', 'postId', 'oldStatus', 'newStatus'] },
  { event: 'delete_comment', description: 'A comment was deleted for good.', dataFields: ['commentId', 'postId'] },
  { event: 'edit_comment', description: 'A moderator edited a comment.', dataFields: ['commentId', 'postId', 'status', 'authorName', 'content'], note: 'Contains the comment text and author name.' },
  { event: 'profile_update', description: 'A user profile was updated.', dataFields: ['userId', 'username', 'displayName', 'roleId', 'status'] },
  { event: 'set_user_role', description: 'A user role was changed.', dataFields: ['userId', 'oldRole', 'newRole'] },
  { event: 'delete_user', description: 'A user account was deleted.', dataFields: ['userId', 'roleId'] },
  { event: 'password_reset', description: 'A user reset their password (never the password itself).', dataFields: ['userId'] },
  { event: 'delete_attachment', description: 'A media file was deleted for good.', dataFields: ['mediaId'] },
  { event: 'updated_option', description: 'Site settings changed (setting keys only, never values).', dataFields: ['keys'] },
  { event: 'webhook:test', description: 'A test delivery from the admin.', dataFields: ['webhookId', 'message'] },
  { event: '*', description: 'Every event above.', dataFields: [] },
];
/** How long the previous secret keeps signing after a rotation (dual signature). */
export const WEBHOOK_PREVIOUS_SECRET_MS = 24 * 60 * 60 * 1000;

export const WEBHOOK_MAX_ATTEMPTS = 6;
/** Default: turn a webhook off after this many deliveries in a row have used up every attempt. */
export const WEBHOOK_AUTO_DISABLE_AFTER = 10;
export const WEBHOOK_AUTO_DISABLE_OPTIONS = [0, 5, 10, 20] as const;

/** Setting value (`webhook_auto_disable_after`): 5, 10 (default), 20, or 0 = never. */
export function parseWebhookAutoDisableAfter(value: string | undefined | null): number {
  const n = Number.parseInt(value ?? '', 10);
  return (WEBHOOK_AUTO_DISABLE_OPTIONS as readonly number[]).includes(n) ? n : WEBHOOK_AUTO_DISABLE_AFTER;
}

export interface WebhookDTO {
  id: string;
  name: string;
  url: string;
  events: string[];
  isActive: boolean;
  /** Until when the previous secret still signs (dual signature); null when not rotating. */
  previousSecretExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryDTO {
  id: string;
  webhookId: string;
  event: string;
  status: 'pending' | 'success' | 'failed';
  responseStatus: number | null;
  responseBody: string | null;
  attempts: number;
  /** What was sent, with secret-looking values redacted (for the delivery log). */
  payload: unknown;
  createdAt: string;
  deliveredAt: string | null;
}

export class WebhookError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'WebhookError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * Receiver-side check (task 146): true when `signature` matches the raw body
 * under any of `secrets` (current first, previous during rotation) and the
 * timestamp is within `toleranceSeconds` (replay window, default 5 minutes).
 * Compare against the raw request body bytes, never re-serialised JSON.
 */
export function verifyWebhookSignature(
  secrets: string | string[],
  timestamp: string,
  body: string,
  signature: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {}
): boolean {
  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts)) return false;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > (options.toleranceSeconds ?? 300)) return false;
  const given = Buffer.from(signature.trim());
  return (Array.isArray(secrets) ? secrets : [secrets]).some((secret) => {
    const expected = Buffer.from(signWebhookPayload(secret, timestamp, body));
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const SEALED = 'enc1:';
const sealPurpose = (id: string) => `webhook-secret:${id}`;

/** Seals a signing secret with AES-GCM when `MAYO_SECRET_KEY` is set (bound to this webhook); otherwise it stays as before. */
function sealSecret(id: string, plain: string): string {
  return secretKeyConfigured() ? SEALED + encryptSecret(plain, sealPurpose(id)) : plain;
}

/** Opens a stored secret; a plain value from before sealing (or with no key set) is used as it is. */
function openSecret(id: string, stored: string): string {
  if (!stored.startsWith(SEALED)) return stored;
  try {
    return decryptSecret(stored.slice(SEALED.length), sealPurpose(id));
  } catch {
    throw new WebhookError('WEBHOOK_SECRET_UNREADABLE', 'The stored webhook secret cannot be decrypted (MAYO_SECRET_KEY changed?). Rotate the secret to set a new one.', 500);
  }
}

/** Trims and de-duplicates events; an unknown event would never fire, so it is refused instead of stored. */
export function normalizeWebhookEvents(events: string[]): string[] {
  const unique = [...new Set(events.map((e) => e.trim()).filter(Boolean))];
  const unknown = unique.filter((e) => !(SUPPORTED_WEBHOOK_EVENTS as readonly string[]).includes(e));
  if (unique.length === 0 || unknown.length > 0) {
    throw new WebhookError(
      'INVALID_WEBHOOK_EVENT',
      unknown.length > 0 ? `Unknown webhook event(s): ${unknown.join(', ')}. Supported: ${SUPPORTED_WEBHOOK_EVENTS.join(', ')}.` : 'Pick at least one webhook event.'
    );
  }
  return unique;
}

export async function validateWebhookUrl(
  rawUrl: string,
  options: {
    allowPrivate?: boolean;
    lookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  } = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new WebhookError('INVALID_WEBHOOK_URL', 'Webhook URL is not a valid URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new WebhookError('INVALID_WEBHOOK_URL', 'Webhook URL must use http or https.');
  }
  if (parsed.username || parsed.password) {
    throw new WebhookError('INVALID_WEBHOOK_URL', 'Webhook URL must not contain a user name or password; the signing secret proves who sent it.');
  }
  if (parsed.hash) {
    throw new WebhookError('INVALID_WEBHOOK_URL', 'Webhook URL must not contain a #fragment.');
  }

  if (options.allowPrivate) {
    return parsed;
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new WebhookError('SSRF_BLOCKED', 'Webhook URL cannot target private or loopback IPs.');
    }
    return parsed;
  }

  if (host === 'localhost' || host.endsWith('.local')) {
    throw new WebhookError('SSRF_BLOCKED', 'Webhook URL cannot target localhost.');
  }

  const lookupFn = options.lookup ?? ((h: string) => dnsLookup(h, { all: true }));
  try {
    const records = await lookupFn(host);
    if (records.length === 0 || records.some((r) => isPrivateOrReservedIp(r.address))) {
      throw new WebhookError('SSRF_BLOCKED', 'Webhook hostname resolves to a private or reserved IP.');
    }
  } catch (err) {
    if (err instanceof WebhookError) throw err;
    // Allow creation if DNS is offline in isolated environments; delivery will re-verify.
  }

  return parsed;
}

function toWebhookDTO(row: typeof webhooks.$inferSelect): WebhookDTO {
  let events: string[] = [];
  try {
    events = JSON.parse(row.eventsJson) as string[];
  } catch {
    events = [];
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events,
    isActive: row.isActive,
    previousSecretExpiresAt:
      row.previousSecret && row.previousSecretExpiresAt && Date.parse(row.previousSecretExpiresAt) > Date.now()
        ? row.previousSecretExpiresAt
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toDeliveryDTO(row: typeof webhookDeliveries.$inferSelect): WebhookDeliveryDTO {
  return {
    id: row.id,
    webhookId: row.webhookId,
    event: row.event,
    status: row.status,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    attempts: row.attempts,
    payload: redactPayload(safeJson(row.payloadJson)),
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
  };
}

export async function createWebhook(
  db: MayoDB,
  input: {
    name: string;
    url: string;
    events: string[];
    secret?: string;
    isActive?: boolean;
  },
  urlOptions?: { allowPrivate?: boolean }
): Promise<{ webhook: WebhookDTO; secret: string }> {
  await validateWebhookUrl(input.url, urlOptions);
  const events = normalizeWebhookEvents(input.events);

  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const secret = input.secret?.trim() || randomBytes(24).toString('hex');
  if (secret.length < 8) {
    throw new WebhookError('INVALID_WEBHOOK_SECRET', 'Webhook secret must be at least 8 characters.');
  }

  await execRun(db.insert(webhooks)
    .values({
      id,
      name: input.name.trim(),
      url: input.url.trim(),
      eventsJson: JSON.stringify(events),
      secret: sealSecret(id, secret),
      isActive: input.isActive ?? true,
      createdAt: nowIso,
      updatedAt: nowIso,
    }));

  const row = (await execGet(db.select().from(webhooks).where(eq(webhooks.id, id))))!;
  return { webhook: toWebhookDTO(row), secret };
}

export type WebhookSortField = 'name' | 'createdAt' | 'updatedAt';
export const WEBHOOK_SORT_FIELDS: WebhookSortField[] = ['name', 'createdAt', 'updatedAt'];

export interface WebhookListOptions {
  limit?: number;
  offset?: number;
  /** Only turned-on (true) or turned-off (false) webhooks. */
  isActive?: boolean;
  /** Only webhooks subscribed to this event (a `*` subscription matches every event). */
  event?: string;
  /** Case-insensitive substring of the name or URL. */
  search?: string;
  sort?: { field: WebhookSortField; direction: 'asc' | 'desc' };
}

function webhookListWhere(options: WebhookListOptions) {
  const conditions = [];
  if (options.isActive !== undefined) conditions.push(eq(webhooks.isActive, options.isActive));
  if (options.event) {
    // eventsJson is a JSON array; match the quoted event (or the `*` wildcard)
    // so `save_post` never matches a longer event name containing it.
    conditions.push(
      or(like(webhooks.eventsJson, `%"${options.event}"%`), like(webhooks.eventsJson, '%"*"%'))
    );
  }
  if (options.search) {
    const needle = `%${options.search.replace(/[%_\\]/g, '\\$&')}%`;
    conditions.push(or(sql`lower(${webhooks.name}) like lower(${needle})`, sql`lower(${webhooks.url}) like lower(${needle})`));
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function countWebhooks(db: MayoDB, options: WebhookListOptions = {}): Promise<number> {
  const where = webhookListWhere(options);
  const row = await execGet(
    where ? db.select({ n: count() }).from(webhooks).where(where) : db.select({ n: count() }).from(webhooks)
  );
  return Number(row?.n ?? 0);
}

/** Without options it returns every webhook (the test route checks membership); the list route pages it. */
export async function listWebhooks(db: MayoDB, options: WebhookListOptions = {}): Promise<WebhookDTO[]> {
  const where = webhookListWhere(options);
  const sortColumn =
    options.sort?.field === 'name' ? webhooks.name : options.sort?.field === 'updatedAt' ? webhooks.updatedAt : webhooks.createdAt;
  const order = options.sort?.direction === 'asc' ? asc(sortColumn) : desc(sortColumn);
  const base = db.select().from(webhooks);
  return (
    await execAll(
      (where ? base.where(where) : base)
        .orderBy(order, desc(webhooks.id))
        .limit(options.limit ?? 100000)
        .offset(options.offset ?? 0)
    )
  ).map(toWebhookDTO);
}

export async function getWebhook(db: MayoDB, id: string): Promise<WebhookDTO | null> {
  const row = await execGet(db.select().from(webhooks).where(eq(webhooks.id, id)));
  return row ? toWebhookDTO(row) : null;
}

export async function updateWebhook(
  db: MayoDB,
  id: string,
  input: {
    name?: string;
    url?: string;
    events?: string[];
    isActive?: boolean;
  },
  urlOptions?: { allowPrivate?: boolean }
): Promise<WebhookDTO> {
  const existing = await execGet(db.select().from(webhooks).where(eq(webhooks.id, id)));
  if (!existing) {
    throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  }
  if (input.url !== undefined) {
    await validateWebhookUrl(input.url, urlOptions);
  }

  await execRun(db.update(webhooks)
    .set({
      name: input.name !== undefined ? input.name.trim() : existing.name,
      url: input.url !== undefined ? input.url.trim() : existing.url,
      eventsJson: input.events !== undefined ? JSON.stringify(normalizeWebhookEvents(input.events)) : existing.eventsJson,
      isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(webhooks.id, id)));

  const updated = (await execGet(db.select().from(webhooks).where(eq(webhooks.id, id))))!;
  return toWebhookDTO(updated);
}

export async function deleteWebhook(db: MayoDB, id: string): Promise<void> {
  const existing = await execGet(db.select().from(webhooks).where(eq(webhooks.id, id)));
  if (!existing) {
    throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  }
  await execRun(db.delete(webhooks).where(eq(webhooks.id, id)));
}

export type WebhookDeliveryStatus = WebhookDeliveryDTO['status'];

export interface WebhookDeliveryListOptions {
  status?: WebhookDeliveryStatus;
  event?: string;
  limit?: number;
  offset?: number;
}

function deliveryWhere(webhookId: string, options: WebhookDeliveryListOptions) {
  const conditions = [eq(webhookDeliveries.webhookId, webhookId)];
  if (options.status) conditions.push(eq(webhookDeliveries.status, options.status));
  if (options.event) conditions.push(eq(webhookDeliveries.event, options.event));
  return and(...conditions);
}

export async function listWebhookDeliveries(
  db: MayoDB,
  webhookId: string,
  options: WebhookDeliveryListOptions = {}
): Promise<WebhookDeliveryDTO[]> {
  const where = deliveryWhere(webhookId, options);
  return (await execAll(db
    .select()
    .from(webhookDeliveries)
    .where(where)
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(Math.min(500, Math.max(1, options.limit ?? 50)))
    .offset(Math.max(0, options.offset ?? 0))))
    .map(toDeliveryDTO);
}

export async function countWebhookDeliveries(
  db: MayoDB,
  webhookId: string,
  status?: WebhookDeliveryStatus,
  event?: string
): Promise<number> {
  const row = await execGet(
    db.select({ n: count() }).from(webhookDeliveries).where(deliveryWhere(webhookId, { status, event }))
  );
  return Number(row?.n ?? 0);
}

/** One delivery of one webhook, or null (a delivery of another webhook is not visible here). */
export async function getWebhookDelivery(
  db: MayoDB,
  webhookId: string,
  deliveryId: string
): Promise<WebhookDeliveryDTO | null> {
  const row = await execGet(
    db
      .select()
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.id, deliveryId), eq(webhookDeliveries.webhookId, webhookId)))
  );
  return row ? toDeliveryDTO(row) : null;
}

export interface WebhookStats {
  total: number;
  byStatus: Record<WebhookDeliveryStatus, number>;
  byEvent: Array<{ event: string; total: number; success: number; failed: number }>;
  /** Share of finished deliveries that succeeded (0-1), null when none finished yet. */
  successRate: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

/** Delivery health of one webhook for the admin card and monitoring. */
export async function getWebhookStats(db: MayoDB, webhookId: string): Promise<WebhookStats | null> {
  if (!(await getWebhook(db, webhookId))) return null;
  const rows = await execAll<{ event: string; status: WebhookDeliveryStatus; n: number | string }>(
    db
      .select({ event: webhookDeliveries.event, status: webhookDeliveries.status, n: sql<number>`count(*)` })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, webhookId))
      .groupBy(webhookDeliveries.event, webhookDeliveries.status)
  );
  const byStatus: Record<WebhookDeliveryStatus, number> = { pending: 0, success: 0, failed: 0 };
  const events = new Map<string, WebhookStats['byEvent'][number]>();
  let total = 0;
  for (const row of rows) {
    const n = Number(row.n);
    total += n;
    if (row.status in byStatus) byStatus[row.status] += n;
    const entry = events.get(row.event) ?? { event: row.event, total: 0, success: 0, failed: 0 };
    entry.total += n;
    if (row.status === 'success' || row.status === 'failed') entry[row.status] += n;
    events.set(row.event, entry);
  }
  const lastOf = async (status: WebhookDeliveryStatus): Promise<string | null> => {
    const found = await execAll<{ v: string | null }>(
      db
        .select({ v: sql<string | null>`max(${webhookDeliveries.createdAt})` })
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, status)))
    );
    return found[0]?.v ?? null;
  };
  const finished = byStatus.success + byStatus.failed;
  return {
    total,
    byStatus,
    byEvent: [...events.values()].sort((a, b) => b.total - a.total || a.event.localeCompare(b.event)),
    successRate: finished > 0 ? byStatus.success / finished : null,
    lastSuccessAt: await lastOf('success'),
    lastFailureAt: await lastOf('failed'),
  };
}

/**
 * Queues fresh copies of the newest failed deliveries (capped), so a
 * receiver that was down can catch up without clicking each one.
 * Returns how many were queued and how many failed rows remain.
 */
export async function redeliverFailedDeliveries(
  db: MayoDB,
  webhookId: string,
  limit = 25
): Promise<{ queued: number; remainingFailed: number; deliveryIds: string[] }> {
  const hook = await execGet(db.select().from(webhooks).where(eq(webhooks.id, webhookId)));
  if (!hook) throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  if (!hook.isActive) {
    throw new WebhookError(
      'WEBHOOK_DISABLED',
      'This webhook is turned off, so failed deliveries were not sent again. Turn it on first, then send again.',
      409
    );
  }
  const capped = Math.min(100, Math.max(1, Math.floor(limit) || 25));
  const failed = await listWebhookDeliveries(db, webhookId, { status: 'failed', limit: capped });
  const deliveryIds: string[] = [];
  for (const delivery of failed) {
    deliveryIds.push((await redeliverWebhookDelivery(db, webhookId, delivery.id)).id);
  }
  const remainingFailed = Math.max(0, (await countWebhookDeliveries(db, webhookId, 'failed')) - deliveryIds.length);
  return { queued: deliveryIds.length, remainingFailed, deliveryIds };
}

/** Sets a new signing secret (the caller's, or a fresh random one) and returns it once; the old one stops working at once. */
export async function rotateWebhookSecret(
  db: MayoDB,
  id: string,
  provided?: string
): Promise<{ webhook: WebhookDTO; secret: string }> {
  const existing = await execGet(db.select().from(webhooks).where(eq(webhooks.id, id)));
  if (!existing) {
    throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  }
  const secret = provided?.trim() || randomBytes(24).toString('hex');
  if (secret.length < 8) {
    throw new WebhookError('INVALID_WEBHOOK_SECRET', 'Webhook secret must be at least 8 characters.');
  }
  // Dual signature: the old secret keeps signing in a second header for 24h,
  // so receivers can switch over without dropping deliveries.
  await execRun(db.update(webhooks)
    .set({
      secret: sealSecret(id, secret),
      previousSecret: existing.secret,
      previousSecretExpiresAt: new Date(Date.now() + WEBHOOK_PREVIOUS_SECRET_MS).toISOString(),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(webhooks.id, id)));
  const updated = (await execGet(db.select().from(webhooks).where(eq(webhooks.id, id))))!;
  return { webhook: toWebhookDTO(updated), secret };
}

/** Queues a fresh copy of an earlier delivery (same event and payload), so a receiver that was down can catch up. */
export async function redeliverWebhookDelivery(db: MayoDB, webhookId: string, deliveryId: string): Promise<WebhookDeliveryDTO> {
  const hook = await execGet(db.select().from(webhooks).where(eq(webhooks.id, webhookId)));
  if (!hook) {
    throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  }
  if (!hook.isActive) {
    throw new WebhookError(
      'WEBHOOK_DISABLED',
      'This webhook is turned off, so the delivery was not sent again. Turn it on first, then send again.',
      409
    );
  }
  const original = await execGet(db
    .select()
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.id, deliveryId), eq(webhookDeliveries.webhookId, webhookId))));
  if (!original) {
    throw new WebhookError('DELIVERY_NOT_FOUND', 'Webhook delivery not found.', 404);
  }
  const id = randomUUID();
  let payloadJson = original.payloadJson;
  try {
    const parsed = JSON.parse(original.payloadJson) as Record<string, unknown>;
    parsed.id = id;
    // A replay is a new delivery: a stale payload timestamp would look like
    // a replayed capture to a receiver that checks it.
    parsed.timestamp = new Date().toISOString();
    payloadJson = JSON.stringify(parsed);
  } catch {
    // A payload that is not JSON is copied as it was.
  }
  await execRun(db.insert(webhookDeliveries)
    .values({
      id,
      webhookId,
      event: original.event,
      payloadJson,
      status: 'pending',
      attempts: 0,
      createdAt: new Date().toISOString(),
    }));
  await enqueueJob(db, { type: 'webhook:deliver', payload: { deliveryId: id }, maxAttempts: WEBHOOK_MAX_ATTEMPTS });
  const row = (await execGet(db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, id))))!;
  return toDeliveryDTO(row);
}

export async function dispatchWebhookEvent(
  db: MayoDB,
  event: string,
  payload: unknown,
  targetWebhookId?: string
): Promise<string[]> {
  const activeHooks = targetWebhookId
    ? await execAll(db.select().from(webhooks).where(eq(webhooks.id, targetWebhookId)))
    : await execAll(db.select().from(webhooks).where(eq(webhooks.isActive, true)));
  const deliveryIds: string[] = [];
  const nowIso = new Date().toISOString();

  for (const hook of activeHooks) {
    let events: string[] = [];
    try {
      events = JSON.parse(hook.eventsJson) as string[];
    } catch {
      continue;
    }
    if (!events.includes(event) && !events.includes('*') && !(targetWebhookId && event === 'webhook:test')) {
      continue;
    }

    const deliveryId = randomUUID();
    await execRun(db.insert(webhookDeliveries)
      .values({
        id: deliveryId,
        webhookId: hook.id,
        event,
        // `id` is the delivery id (also the X-Mayo-Delivery header): stable
        // across retries of this delivery, so receivers can de-duplicate.
        payloadJson: JSON.stringify({ id: deliveryId, event, timestamp: nowIso, data: payload }),
        status: 'pending',
        attempts: 0,
        createdAt: nowIso,
      }));

    await enqueueJob(db, {
      type: 'webhook:deliver',
      payload: { deliveryId },
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
    });
    deliveryIds.push(deliveryId);
  }

  return deliveryIds;
}

/**
 * A receiver that has used up every attempt on several deliveries in a row is gone or broken:
 * turn the webhook off so it stops queueing work, until an admin turns it back on.
 * A success (or a delivery still retrying) in between resets the count.
 */
async function maybeAutoDisable(db: MayoDB, webhookId: string): Promise<void> {
  const setting = await execGet(
    db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'webhook_auto_disable_after'))
  );
  const after = parseWebhookAutoDisableAfter(setting?.value);
  if (after === 0) return; // never auto-disable
  const recent = await execAll(db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(after + 5));
  let exhausted = 0;
  for (const row of recent) {
    if (row.status === 'failed' && row.attempts >= WEBHOOK_MAX_ATTEMPTS) exhausted++;
    else break;
  }
  if (exhausted < after) return;
  const hook = await execGet(db.select().from(webhooks).where(eq(webhooks.id, webhookId)));
  if (!hook || !hook.isActive) return; // already off: no repeat notice
  await execRun(db.update(webhooks)
    .set({ isActive: false, updatedAt: new Date().toISOString() })
    .where(eq(webhooks.id, webhookId)));
  // Admin notice (top of the admin, settings:manage) plus a durable audit entry.
  try {
    setPluginNotice('mayo', `webhook-${webhookId.slice(0, 24)}`, {
      text: `Webhook "${hook.name}" was turned off after ${after} failed deliveries in a row. Check the receiver, then turn it back on in Admin → Webhooks.`,
      tone: 'warning',
      capability: 'settings:manage',
    });
  } catch {
    // A notice must never break delivery bookkeeping.
  }
  await recordAudit(db, {
    actorId: null,
    action: 'webhook.auto_disabled',
    targetType: 'webhook',
    targetId: webhookId,
    details: { name: hook.name, consecutiveFailures: exhausted, threshold: after },
  });
}

export async function deliverWebhookJob(
  db: MayoDB,
  deliveryId: string,
  options: { fetchFn?: typeof fetch; allowPrivate?: boolean; lookup?: (hostname: string) => Promise<Array<{ address: string; family?: number }>> } = {}
): Promise<WebhookDeliveryDTO> {
  const delivery = await execGet(db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, deliveryId)));
  if (!delivery) {
    throw new WebhookError('DELIVERY_NOT_FOUND', `Webhook delivery '${deliveryId}' not found.`, 404);
  }

  const hook = await execGet(db.select().from(webhooks).where(eq(webhooks.id, delivery.webhookId)));
  if (!hook) {
    throw new WebhookError('WEBHOOK_NOT_FOUND', 'Parent webhook not found.', 404);
  }

  // Turned off after this was queued: do not send (an explicit test still goes, so it can be checked before turning it on).
  if (!hook.isActive && delivery.event !== 'webhook:test') {
    await execRun(db.update(webhookDeliveries)
      .set({ status: 'failed', responseBody: 'Webhook is turned off; delivery skipped.', deliveredAt: null })
      .where(eq(webhookDeliveries.id, delivery.id)));
    const skipped = (await execGet(db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delivery.id))))!;
    return toDeliveryDTO(skipped);
  }

  await validateWebhookUrl(hook.url, { allowPrivate: options.allowPrivate });

  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhookPayload(openSecret(hook.id, hook.secret), timestamp, delivery.payloadJson);
  const fetchImpl = options.fetchFn ?? fetch;
  const attempts = delivery.attempts + 1;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mayo-Webhooks/1.0',
    'X-Mayo-Event': delivery.event,
    'X-Mayo-Delivery': delivery.id,
    'X-Mayo-Timestamp': timestamp,
    'X-Mayo-Signature-256': signature,
  };
  if (hook.previousSecret && hook.previousSecretExpiresAt && Date.parse(hook.previousSecretExpiresAt) > Date.now()) {
    headers['X-Mayo-Signature-Previous-256'] = signWebhookPayload(openSecret(hook.id, hook.previousSecret), timestamp, delivery.payloadJson);
  }

  try {
    let status: number;
    let respText: string;
    if (options.fetchFn || options.allowPrivate) {
      // Tests and explicitly allowed private targets: plain fetch.
      const res = await fetchImpl(hook.url, { method: 'POST', headers, body: delivery.payloadJson, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      status = res.status;
      respText = (await res.text()).slice(0, 1000);
    } else {
      // Connect to the address that was just checked (no second DNS lookup: DNS rebinding), with an
      // overall 10 s limit and a small response cap. Redirects are never followed.
      const target = new URL(hook.url);
      const pinned = await resolvePublicAddress(target.hostname, options.lookup);
      const res = await pinnedRequest(target, pinned, { method: 'POST', headers, body: delivery.payloadJson, timeoutMs: 10_000, deadlineMs: 10_000, maxBytes: 64 * 1024, truncate: true });
      status = res.status;
      respText = res.body.slice(0, 1000);
    }
    const nowIso = new Date().toISOString();
    const ok = status >= 200 && status < 300;

    await execRun(db.update(webhookDeliveries)
      .set({
        status: ok ? 'success' : 'failed',
        responseStatus: status,
        responseBody: respText,
        attempts,
        deliveredAt: ok ? nowIso : null,
      })
      .where(eq(webhookDeliveries.id, delivery.id)));

    if (!ok) {
      // The receiver's own response body stays in the log (QA5): throwing here
      // used to land in the catch below, which overwrote it with "HTTP 500".
      await maybeAutoDisable(db, hook.id);
      throw new Error(`Webhook endpoint returned HTTP ${status}`);
    }
  } catch (err) {
    if (err instanceof Error && /^Webhook endpoint returned HTTP \d+$/.test(err.message)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    await execRun(db.update(webhookDeliveries)
      .set({
        status: 'failed',
        responseStatus: null, // an answer to an earlier try says nothing about this one
        responseBody: msg.slice(0, 1000),
        attempts,
      })
      .where(eq(webhookDeliveries.id, delivery.id)));
    await maybeAutoDisable(db, hook.id);
    throw err;
  }

  const updated = (await execGet(db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, delivery.id))))!;
  return toDeliveryDTO(updated);
}

/** Finished deliveries are kept this long for the admin log, then purged. */
export const WEBHOOK_DELIVERY_RETENTION_DAYS = 30;

/**
 * Deletes success/failed deliveries older than the retention window
 * (task 146). Pending deliveries are never purged: they still owe a send.
 * Returns how many rows were deleted.
 */
export async function purgeOldWebhookDeliveries(db: MayoDB, nowMs: number = Date.now()): Promise<number> {
  const cutoff = new Date(nowMs - WEBHOOK_DELIVERY_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  let deleted = 0;
  for (;;) {
    const due = await execAll(
      db.select({ id: webhookDeliveries.id }).from(webhookDeliveries)
        .where(and(lt(webhookDeliveries.createdAt, cutoff), inArray(webhookDeliveries.status, ['success', 'failed'])))
        .limit(1000)
    );
    if (due.length === 0) return deleted;
    await execRun(db.delete(webhookDeliveries).where(inArray(webhookDeliveries.id, due.map((r) => r.id))));
    deleted += due.length;
    if (due.length < 1000) return deleted;
  }
}

/** Deletes one webhook's finished deliveries older than `olderThanDays` (pending rows still owe a send). */
export async function purgeWebhookDeliveries(
  db: MayoDB,
  webhookId: string,
  options: { olderThanDays?: number; status?: 'success' | 'failed' } = {}
): Promise<number> {
  const hook = await execGet(db.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.id, webhookId)));
  if (!hook) throw new WebhookError('WEBHOOK_NOT_FOUND', 'Webhook not found.', 404);
  const days = options.olderThanDays ?? WEBHOOK_DELIVERY_RETENTION_DAYS;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const statuses = options.status ? [options.status] : (['success', 'failed'] as const);
  let deleted = 0;
  for (;;) {
    const due = await execAll(
      db.select({ id: webhookDeliveries.id }).from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.webhookId, webhookId), lt(webhookDeliveries.createdAt, cutoff), inArray(webhookDeliveries.status, [...statuses])))
        .limit(1000)
    );
    if (due.length === 0) return deleted;
    await execRun(db.delete(webhookDeliveries).where(inArray(webhookDeliveries.id, due.map((r) => r.id))));
    deleted += due.length;
    if (due.length < 1000) return deleted;
  }
}

/** Queues the daily delivery purge once (the handler re-queues itself). */
export async function scheduleNextWebhookPurge(db: MayoDB, runAtMs: number = Date.now() + 24 * 60 * 60 * 1000): Promise<void> {
  const existing = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'webhook:purge-deliveries'), eq(backgroundJobs.status, 'pending')))
  );
  if (existing) return;
  await enqueueJob(db, { type: 'webhook:purge-deliveries', uniqueKey: 'webhook:purge-deliveries', runAt: new Date(runAtMs).toISOString() });
}

let bridgeRegistered = false;

export function registerWebhookEventBridge(getDb: () => MayoDB): void {
  if (bridgeRegistered) return;
  bridgeRegistered = true;

  // Every supported event except the admin test and the `*` wildcard is a
  // core hook: deriving the list keeps a new event from being subscribable
  // but never firing (or firing but not subscribable).
  const bridgedEvents = SUPPORTED_WEBHOOK_EVENTS.filter((e) => e !== 'webhook:test' && e !== '*');

  for (const eventName of bridgedEvents) {
    pluginEngine.hooks.on(eventName, async (payload) => {
      try {
        const db = getDb();
        // Form fields are what visitors typed: they stay on the site.
        // Receivers get the form and submission ids and can read the
        // submission through the admin API with their own credentials.
        const data =
          eventName === 'form_submitted' && payload && typeof payload === 'object'
            ? { form: (payload as { form?: unknown }).form, submissionId: (payload as { submissionId?: unknown }).submissionId }
            : payload;
        await dispatchWebhookEvent(db, eventName, data);
      } catch {
        // Ignore if DB is not initialized yet
      }
    });
  }
}
