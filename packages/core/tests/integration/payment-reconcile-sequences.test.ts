import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { reconcilePendingOrders, listUnmatchedRefunds, dismissUnmatchedRefund, setPaymentProvider, type PaymentProvider } from '../../src/server/services/payments/payment-service.js';
import { ensureSequence, nextSequenceNumber, formatSequenceNumber } from '../../src/server/services/payments/sequences.js';
import { ensurePaymentTables } from '../../src/server/services/payments/tables.js';
import { inTransaction, sqlFor } from '../../src/server/services/schema/model-service.js';

// #119: a lost webhook is found by asking the provider; invoice numbers have no gaps or duplicates.

describe('payment reconciliation and gapless sequences', () => {
  let dir: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const sessions = new Map<string, Record<string, unknown>>();
  const provider: PaymentProvider = {
    name: 'fake',
    mode: 'test',
    async createCheckout() {
      return { sessionId: 'cs_x', url: 'https://checkout.stripe.com/c/pay/cs_x' };
    },
    async refund() {
      return { id: 're_1' };
    },
    async cancelSubscription() {},
    async invoicePaymentIntent() {
      return null;
    },
    async retrieveSession(id: string) {
      const s = sessions.get(id);
      if (!s) throw new Error('unknown session');
      return { id, ...s } as never;
    },
  };

  const insertOrder = async (id: string, session: string, createdAt: string) => {
    const sql = await ensurePaymentTables(getDatabase());
    await sql.run(
      "INSERT INTO mayo_payment_orders (id, plugin, reference, status, kind, livemode, currency, amount_total, refunded_amount, items_json, metadata_json, provider_session_id, created_at, updated_at, provider) VALUES (?, 'shop', NULL, 'pending', 'payment', 0, 'usd', 2000, 0, '[]', '{}', ?, ?, ?, 'stripe')",
      [id, session, createdAt, createdAt]
    );
    return sql;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-recon-'));
    mkdirSync(join(dir, 'data'), { recursive: true });
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    loadEnvConfig(true);
    setPaymentProvider(provider);
  });

  afterAll(() => {
    setPaymentProvider(null);
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    loadEnvConfig(true);
  });

  it('settles an old pending order whose webhook was lost, once', async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const sql = await insertOrder('ord_lost', 'cs_lost', old);
    sessions.set('cs_lost', { status: 'complete', payment_status: 'paid', mode: 'payment', amount_total: 2000, currency: 'usd', payment_intent: 'pi_lost', client_reference_id: 'ord_lost', livemode: false });
    expect(await reconcilePendingOrders(getDatabase())).toBe(1);
    const [row] = await sql.all('SELECT status FROM mayo_payment_orders WHERE id = ?', ['ord_lost']);
    expect(row?.status).toBe('paid');
    expect(await reconcilePendingOrders(getDatabase())).toBe(0);
  });

  it('expires an abandoned checkout and leaves young or still-open orders alone', async () => {
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const sql = await insertOrder('ord_exp', 'cs_exp', old);
    await insertOrder('ord_open', 'cs_open', old);
    await insertOrder('ord_young', 'cs_young', new Date().toISOString());
    sessions.set('cs_exp', { status: 'expired', payment_status: 'unpaid', mode: 'payment', livemode: false });
    sessions.set('cs_open', { status: 'open', payment_status: 'unpaid', mode: 'payment', livemode: false });
    sessions.set('cs_young', { status: 'complete', payment_status: 'paid', mode: 'payment', amount_total: 2000, currency: 'usd', livemode: false });
    expect(await reconcilePendingOrders(getDatabase())).toBe(1);
    const rows = await sql.all("SELECT id, status FROM mayo_payment_orders WHERE id IN ('ord_exp','ord_open','ord_young')");
    const by = Object.fromEntries(rows.map((r) => [String(r.id), String(r.status)]));
    expect(by).toEqual({ ord_exp: 'expired', ord_open: 'pending', ord_young: 'pending' });
  });

  it('100 concurrent invoice numbers are gapless and unique; a rolled-back one is reused', async () => {
    const conn = getDatabase();
    await ensureSequence(conn, 'invoice');
    await ensureSequence(conn, 'invoice');
    const sql = sqlFor(conn);
    await sql.run('CREATE TABLE IF NOT EXISTS test_invoices (number VARCHAR(20) PRIMARY KEY)');
    const issue = (fail = false) =>
      inTransaction(conn, async (tx) => {
        const n = await nextSequenceNumber(tx, 'invoice');
        if (fail) throw new Error('rollback');
        await tx.run('INSERT INTO test_invoices (number) VALUES (?)', [formatSequenceNumber('INV-', n)]);
        return n;
      });
    await issue(true).catch(() => undefined);
    const numbers = await Promise.all(Array.from({ length: 100 }, () => issue()));
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
    const [{ c }] = (await sql.all('SELECT COUNT(*) AS c FROM test_invoices')) as Array<{ c: number }>;
    expect(Number(c)).toBe(100);
  });
  it('lists a parked refund for the owner and lets the owner dismiss it, with a log entry', async () => {
    const conn = getDatabase();
    const sql = await ensurePaymentTables(conn);
    await sql.run("INSERT INTO mayo_payment_unmatched (payment_intent, refunded_amount, created_at) VALUES ('pi_orphan', 500, ?)", [new Date().toISOString()]);
    const list = await listUnmatchedRefunds(conn);
    expect(list).toEqual([expect.objectContaining({ paymentIntent: 'pi_orphan', refundedAmount: 500 })]);
    await expect(dismissUnmatchedRefund(conn, 'pi_missing', 'user:1')).rejects.toMatchObject({ httpStatus: 404 });
    await dismissUnmatchedRefund(conn, 'pi_orphan', 'user:1');
    expect(await listUnmatchedRefunds(conn)).toEqual([]);
    const [log] = await sql.all("SELECT actor, action FROM mayo_payment_log WHERE action = 'unmatched_dismissed'");
    expect(log?.actor).toBe('user:1');
  });
});
