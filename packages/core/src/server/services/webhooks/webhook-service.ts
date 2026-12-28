/**
 * @module services/webhooks/webhook-service.ts
 * @description Event-driven webhook subscriptions, HMAC-SHA256 payload signing,
 * SSRF-safe URL validation, delivery logging, and background job dispatch.
 */

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { count, desc, eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { webhookDeliveries, webhooks } from '../../db/schema.js';
import { enqueueJob } from '../jobs/job-queue.js';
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
  'webhook:test',
  '*',
] as const;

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

function toDeliveryDTO(row: typeof webhookDeliveries.$inferSelect): WebhookDeliveryDTO {
  return {
    id: row.id,
    webhookId: row.webhookId,
    event: row.event,
    status: row.status,
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    attempts: row.attempts,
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

  const nowIso = new Date().toISOString();
  const id = randomUUID();
  const secret = input.secret?.trim() || randomBytes(24).toString('hex');

  await execRun(db.insert(webhooks)
    .values({
      id,
      name: input.name.trim(),
      url: input.url.trim(),
      eventsJson: JSON.stringify(input.events),
      secret,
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
      eventsJson: input.events !== undefined ? JSON.stringify(input.events) : existing.eventsJson,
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

export async function listWebhookDeliveries(db: MayoDB, webhookId: string): Promise<WebhookDeliveryDTO[]> {
  return (await execAll(db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.webhookId, webhookId))
    .orderBy(desc(webhookDeliveries.createdAt))
    .limit(50)))
    .map(toDeliveryDTO);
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
        payloadJson: JSON.stringify({ event, timestamp: nowIso, data: payload }),
        status: 'pending',
        attempts: 0,
        createdAt: nowIso,
      }));

    await enqueueJob(db, {
      type: 'webhook:deliver',
      payload: { deliveryId },
      maxAttempts: 6,
    });
    deliveryIds.push(deliveryId);
  }

  return deliveryIds;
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

  await validateWebhookUrl(hook.url, { allowPrivate: options.allowPrivate });

  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhookPayload(hook.secret, timestamp, delivery.payloadJson);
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
    throw err;
  }

  const updated = (await execGet(db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, delivery.id))))!;
  return toDeliveryDTO(updated);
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
  ];

  for (const eventName of bridgedEvents) {
    pluginEngine.hooks.on(eventName, async (payload) => {
      try {
        const db = getDb();
        await dispatchWebhookEvent(db, eventName, payload);
      } catch {
        // Ignore if DB is not initialized yet
      }
    });
  }
}
