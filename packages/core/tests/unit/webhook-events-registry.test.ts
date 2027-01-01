import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, createDatabase, getDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  createWebhook,
  dispatchWebhookEvent,
  listWebhookDeliveries,
  normalizeWebhookEvents,
  redeliverWebhookDelivery,
  registerWebhookEventBridge,
  SUPPORTED_WEBHOOK_EVENTS,
  WEBHOOK_EVENT_REGISTRY,
} from '../../src/server/services/webhooks/webhook-service.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

// Tasks 145/146 leftovers: core hooks that already fire (terms, comment
// moderation, user changes, media delete, settings) must reach webhooks too,
// with a registry entry each. Sensitive/noisy hooks stay out on purpose.
const NEW_EVENTS = [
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
] as const;

describe('webhook events and registry (tasks 145/146)', () => {
  let dir: string;
  const saved = { db: process.env.DATABASE_PATH, url: process.env.DATABASE_URL, client: process.env.DATABASE_CLIENT };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-webhook-events-'));
    process.env.DATABASE_PATH = join(dir, 'mayo.db');
    delete process.env.DATABASE_URL;
    process.env.DATABASE_CLIENT = 'sqlite';
    closeDatabase();
    const c = createDatabase(process.env.DATABASE_PATH);
    runMigrations(c.db);
    c.close();
  });

  afterEach(() => {
    closeDatabase();
    for (const [k, v] of [['DATABASE_PATH', saved.db], ['DATABASE_URL', saved.url], ['DATABASE_CLIENT', saved.client]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('supports the new events and keeps sensitive/noisy hooks out', () => {
    for (const event of NEW_EVENTS) {
      expect(SUPPORTED_WEBHOOK_EVENTS, event).toContain(event);
      expect(normalizeWebhookEvents([event])).toEqual([event]);
    }
    // privacy_erase carries an email, page_view is per-visit volume and
    // job_failed could re-trigger itself through a failing webhook job.
    for (const event of ['privacy_erase', 'page_view', 'job_failed', 'wp_login_failed', 'before_delete_post']) {
      expect(() => normalizeWebhookEvents([event]), event).toThrow(/Unknown webhook event/);
    }
  });

  it('the registry describes every supported event exactly once, with data fields', () => {
    const registered = WEBHOOK_EVENT_REGISTRY.map((e) => e.event);
    expect([...registered].sort()).toEqual([...SUPPORTED_WEBHOOK_EVENTS].sort());
    for (const entry of WEBHOOK_EVENT_REGISTRY) {
      expect(entry.description.length, entry.event).toBeGreaterThan(10);
      if (entry.event !== '*') expect(entry.dataFields.length, entry.event).toBeGreaterThan(0);
    }
  });

  it('bridges a new core hook into a queued delivery', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    registerWebhookEventBridge(() => db);
    const { webhook } = await createWebhook(
      db,
      { name: 'Terms', url: 'https://example.com/hook', events: ['created_term', 'delete_user'] },
      { allowPrivate: true }
    );
    await pluginEngine.hooks.emit('created_term', { termId: 't1', taxonomy: 'category', slug: 'news', name: 'News', parentId: null });
    await pluginEngine.hooks.emit('delete_user', { userId: 'u1', roleId: 'author' });
    const deliveries = await listWebhookDeliveries(db, webhook.id);
    expect(deliveries.map((d) => d.event).sort()).toEqual(['created_term', 'delete_user']);
    const term = deliveries.find((d) => d.event === 'created_term');
    expect((term?.payload as { data: { slug: string } }).data.slug).toBe('news');
  });

  it('refuses a too-short signing secret at creation, like rotation does', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await expect(
      createWebhook(db, { name: 'Weak', url: 'https://example.com/hook', events: ['save_post'], secret: 'short' }, { allowPrivate: true })
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_SECRET' });
  });

  it('a redelivered copy carries a fresh payload id and timestamp (replay)', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const { webhook } = await createWebhook(
      db,
      { name: 'Replay', url: 'https://example.com/hook', events: ['save_post'] },
      { allowPrivate: true }
    );
    const [originalId] = await dispatchWebhookEvent(db, 'save_post', { postId: 'p1' });
    // Age the original payload: a replay must not look like an old delivery
    // to a receiver that checks the payload timestamp.
    const { eq } = await import('drizzle-orm');
    const { webhookDeliveries } = await import('../../src/server/db/schema.js');
    const { execGet, execRun } = await import('../../src/server/db/async-adapter.js');
    const row = (await execGet(db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, originalId!))))!;
    const aged = JSON.parse(row.payloadJson) as Record<string, unknown>;
    aged.timestamp = '2020-01-01T00:00:00.000Z';
    await execRun(db.update(webhookDeliveries).set({ payloadJson: JSON.stringify(aged) }).where(eq(webhookDeliveries.id, originalId!)));
    const copy = await redeliverWebhookDelivery(db, webhook.id, originalId!);
    const payload = copy.payload as { id: string; timestamp: string };
    expect(payload.id).toBe(copy.id);
    expect(payload.id).not.toBe(originalId);
    expect(Math.abs(Date.now() - Date.parse(payload.timestamp))).toBeLessThan(60_000);
    expect(payload.timestamp >= copy.createdAt.slice(0, 19)).toBe(true);
  });
});
