/**
 * @module services/webhooks/webhook-service.ts
 * @description Event-driven webhook subscriptions, HMAC-SHA256 payload signing,
 * SSRF-safe URL validation, delivery logging, and background job dispatch.
 */

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { and, count, desc, eq, inArray, lt } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { backgroundJobs, siteSettings, webhookDeliveries, webhooks } from '../../db/schema.js';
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
  'webhook:test',
  '*',
] as const;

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

export async function countWebhooks(db: MayoDB): Promise<number> {
  const row = await execGet(db.select({ n: count() }).from(webhooks));
  return Number(row?.n ?? 0);
}

/** Without options it returns every webhook (the test route checks membership); the list route pages it. */
export async function listWebhooks(db: MayoDB, options: { limit?: number; offset?: number } = {}): Promise<WebhookDTO[]> {
  return (
    await execAll(
      db
        .select()
        .from(webhooks)
        .orderBy(desc(webhooks.createdAt), desc(webhooks.id))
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

export async function listWebhookDeliveries(
  db: MayoDB,
  webhookId: string,
  options: { status?: WebhookDeliveryStatus; limit?: number; offset?: number } = {}
): Promise<WebhookDeliveryDTO[]> {
  const where = options.status
    ? and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, options.status))
    : eq(webhookDeliveries.webhookId, webhookId);
  return (await execAll(db
    .select()
    .from(webhookDeliveries)
    .where(where)
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .limit(Math.min(500, Math.max(1, options.limit ?? 50)))
    .offset(Math.max(0, options.offset ?? 0))))
    .map(toDeliveryDTO);
}

export async function countWebhookDeliveries(db: MayoDB, webhookId: string, status?: WebhookDeliveryStatus): Promise<number> {
  const where = status
    ? and(eq(webhookDeliveries.webhookId, webhookId), eq(webhookDeliveries.status, status))
    : eq(webhookDeliveries.webhookId, webhookId);
  const row = await execGet(db.select({ n: count() }).from(webhookDeliveries).where(where));
  return Number(row?.n ?? 0);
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
  await execRun(db.update(webhooks)
    .set({ secret: sealSecret(id, secret), updatedAt: new Date().toISOString() })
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

  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mayo-Webhooks/1.0',
    'X-Mayo-Event': delivery.event,
    'X-Mayo-Delivery': delivery.id,
    'X-Mayo-Timestamp': timestamp,
    'X-Mayo-Signature-256': signature,
  };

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
      throw new Error(`Webhook endpoint returned HTTP ${status}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await execRun(db.update(webhookDeliveries)
      .set({
        status: 'failed',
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

  const bridgedEvents = [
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
  ];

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
