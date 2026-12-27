/**
 * @module services/payments/tables.ts
 * @description Payment tables, created on first use on every database engine. Listed in
 * PAYMENT_TABLES so backups, restores and db:switch copy them (they are not Drizzle migrations).
 * Kept free of other payment code so the database tools can import it.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { sqlFor, type Sql } from '../schema/model-service.js';

export const PAYMENT_TABLES = ['mayo_payment_orders', 'mayo_payment_charges', 'mayo_payment_events', 'mayo_payment_unmatched', 'mayo_payment_outbox', 'mayo_payment_log', 'mayo_sequences', 'mayo_sequence_numbers'];

const ready = new WeakSet<DatabaseConnection>();

export async function ensurePaymentTables(conn: DatabaseConnection): Promise<Sql> {
  const sql = sqlFor(conn);
  if (ready.has(conn)) return sql;
  // MySQL/MariaDB: never inherit a latin1 database default (names and metadata can be any language).
  const options = conn.mysql ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  await sql.run(
    'CREATE TABLE IF NOT EXISTS mayo_payment_orders (' +
      'id VARCHAR(64) PRIMARY KEY, plugin VARCHAR(100) NOT NULL, reference VARCHAR(200), status VARCHAR(24) NOT NULL, kind VARCHAR(16) NOT NULL, ' +
      'livemode INTEGER NOT NULL, currency VARCHAR(8) NOT NULL, amount_total BIGINT NOT NULL, refunded_amount BIGINT NOT NULL, ' +
      'items_json TEXT NOT NULL, metadata_json TEXT NOT NULL, user_id VARCHAR(64), customer_email VARCHAR(254), ' +
      'provider_session_id VARCHAR(255) UNIQUE, provider_payment_intent VARCHAR(255), provider_subscription_id VARCHAR(255), provider_customer_id VARCHAR(255), ' +
      'subscription_status VARCHAR(32), subscription_event_at BIGINT, cancel_at_period_end INTEGER, created_at VARCHAR(40) NOT NULL, updated_at VARCHAR(40) NOT NULL, paid_at VARCHAR(40))' +
      options
  );
  // Orders made before there was more than one gateway have no provider: they are Stripe's.
  await sql.run('ALTER TABLE mayo_payment_orders ADD COLUMN provider VARCHAR(16)').catch(() => undefined);
  // Orders paid through a plugin gateway (provider 'gateway') keep its "<plugin>/<id>" key here.
  await sql.run('ALTER TABLE mayo_payment_orders ADD COLUMN gateway VARCHAR(160)').catch(() => undefined);
  // One row per charge: a one-time order has one, a subscription one per paid invoice.
  await sql.run(
    'CREATE TABLE IF NOT EXISTS mayo_payment_charges (payment_intent VARCHAR(255) PRIMARY KEY, order_id VARCHAR(64) NOT NULL, amount BIGINT NOT NULL, refunded_amount BIGINT NOT NULL, locked_until BIGINT NOT NULL, created_at VARCHAR(40) NOT NULL' +
      (conn.mysql ? ', KEY idx_payment_charges_order (order_id)' : '') +
      ')' +
      options
  );
  if (!conn.mysql) await sql.run('CREATE INDEX IF NOT EXISTS idx_payment_charges_order ON mayo_payment_charges (order_id)');
  // A row exists only for an event that was fully processed (written in the same transaction).
  await sql.run('CREATE TABLE IF NOT EXISTS mayo_payment_events (id VARCHAR(255) PRIMARY KEY, type VARCHAR(100) NOT NULL, received_at VARCHAR(40) NOT NULL)' + options);
  // Refunds whose payment is not recorded yet (events can arrive in any order); applied once it is.
  await sql.run('CREATE TABLE IF NOT EXISTS mayo_payment_unmatched (payment_intent VARCHAR(255) PRIMARY KEY, refunded_amount BIGINT NOT NULL, created_at VARCHAR(40) NOT NULL)' + options);
  // Plugin hooks waiting to be delivered (retried until the plugin's handler succeeds).
  await sql.run(
    'CREATE TABLE IF NOT EXISTS mayo_payment_outbox (id VARCHAR(64) PRIMARY KEY, order_id VARCHAR(64) NOT NULL, plugin VARCHAR(100) NOT NULL, hook VARCHAR(64) NOT NULL, payload TEXT NOT NULL, attempts INTEGER NOT NULL, next_attempt_at BIGINT NOT NULL, created_at VARCHAR(40) NOT NULL, delivered_at VARCHAR(40))' +
      options
  );
  await sql.run(
    'CREATE TABLE IF NOT EXISTS mayo_payment_log (id VARCHAR(64) PRIMARY KEY, order_id VARCHAR(64), action VARCHAR(40) NOT NULL, actor VARCHAR(120) NOT NULL, detail TEXT, created_at VARCHAR(40) NOT NULL)' + options
  );
  // Gapless counters (invoice / order numbers); see sequences.ts.
  await sql.run('CREATE TABLE IF NOT EXISTS mayo_sequences (id VARCHAR(64) PRIMARY KEY, value BIGINT NOT NULL)' + options);
  // Number given to a document key of a plugin (same key, same number); see sequences.ts numberFor.
  await sql.run('CREATE TABLE IF NOT EXISTS mayo_sequence_numbers (seq VARCHAR(64) NOT NULL, doc_key VARCHAR(128) NOT NULL, number BIGINT NOT NULL, created_at VARCHAR(40) NOT NULL, PRIMARY KEY (seq, doc_key))' + options);
  ready.add(conn);
  return sql;
}
