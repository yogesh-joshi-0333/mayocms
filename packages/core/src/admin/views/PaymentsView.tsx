/**
 * Orders taken through Stripe, Razorpay or a plugin gateway: list, filter, refund and cancel subscriptions (permission
 * payments:manage). Amounts are stored in the currency's smallest unit; the server validates every
 * refund again.
 */
import { formatSiteDateTime } from '../../shared/site-date';
import { useCallback, useEffect, useState } from 'react';
import { CreditCard, Loader2 } from 'lucide-react';
import { alertDialog, confirmDialog, promptDialog } from '../components/Dialog';
import { brandStyle, plainErrorMessage, plainStatusLabel } from '../ui';
import { paidVia } from '../payment-labels';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';

interface Order {
  id: string;
  plugin: string;
  reference: string | null;
  status: string;
  kind: 'payment' | 'subscription';
  livemode: boolean;
  provider?: string;
  gateway?: string | null;
  currency: string;
  amountTotal: number;
  refundedAmount: number;
  customerEmail: string | null;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
}

interface Status {
  configured: boolean;
  mode: 'test' | 'live' | null;
  webhookConfigured: boolean;
}

const PAGE_SIZE = 25;
const STATUSES = ['pending', 'paid', 'partially_refunded', 'refunded', 'failed', 'expired', 'flagged'];

/** Minor units → money; the number of decimals depends on the currency (JPY has none). */
function decimalsOf(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function money(minor: number, currency: string): string {
  const value = minor / 10 ** decimalsOf(currency);
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(value);
  } catch {
    return `${value} ${currency.toUpperCase()}`;
  }
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1/payments${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as { success?: boolean; data?: T; error?: { message?: string } } | null;
  if (!res.ok || !json?.data) throw new Error(json?.error?.message ?? `Request failed (HTTP ${res.status}).`);
  return json.data;
}

export function PaymentsView({ settings }: { settings: SiteBrandingSettings }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [s, list] = await Promise.all([
        api<Status>('/status'),
        api<{ items: Order[]; total: number }>(`/orders?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}${filter ? `&status=${encodeURIComponent(filter)}` : ''}`),
      ]);
      setStatus(s);
      setOrders(list.items);
      setTotal(list.total);
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Could not load payments.'));
    } finally {
      setLoading(false);
    }
  }, [filter, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (order: Order, run: () => Promise<unknown>) => {
    setBusy(order.id);
    try {
      await run();
      await load();
    } catch (err) {
      await alertDialog({ title: 'That did not work', message: plainErrorMessage(err, 'Something went wrong.') });
    } finally {
      setBusy(null);
    }
  };

  const refund = async (order: Order) => {
    const left = order.amountTotal - order.refundedAmount;
    const factor = 10 ** decimalsOf(order.currency);
    const answer = await promptDialog({
      title: 'Refund payment',
      message: `Up to ${money(left, order.currency)} can be refunded. Refunds cannot be undone.`,
      label: `Amount in ${order.currency.toUpperCase()}`,
      defaultValue: (left / factor).toFixed(decimalsOf(order.currency)),
      confirmText: 'Refund',
      validate: (value) => {
        const minor = Math.round(Number(value) * factor);
        return Number.isFinite(minor) && minor >= 1 && minor <= left ? null : `Enter an amount up to ${money(left, order.currency)}.`;
      },
    });
    if (answer === null) return;
    const amount = Math.round(Number(answer) * factor);
    await act(order, () => api(`/orders/${order.id}/refund`, 'POST', { amount }));
  };

  const cancel = async (order: Order) => {
    const ok = await confirmDialog({
      title: 'Cancel subscription?',
      message: 'The customer keeps access until the end of the period they paid for, then it stops renewing.',
      confirmText: 'Cancel subscription',
      danger: true,
    });
    if (ok) await act(order, () => api(`/orders/${order.id}/cancel-subscription`, 'POST', {}));
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <CreditCard className="w-6 h-6 text-blue-400" aria-hidden="true" /> Payments
        </h1>
        <p className="text-sm text-slate-400 mt-1">Orders taken through Stripe by your plugins.</p>
      </div>

      {status && (!status.configured || !status.webhookConfigured) && (
        <div role="status" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-sm text-slate-100">
          No payment gateway is set up yet, so no payments can be taken. Add the Stripe or Razorpay keys and webhook secret to the site&apos;s{' '}
          <code>.env</code> file and restart. See the <a href="https://github.com/yogesh-joshi-0333/mayocms/blob/main/docs/payments.md" target="_blank" rel="noopener noreferrer" className="underline">payments guide</a>.
        </div>
      )}
      {status?.configured && status.mode === 'test' && (
        <div role="status" className="p-3.5 rounded border border-sky-500/40 bg-sky-500/10 text-sm text-slate-100">Test mode: no real money is charged.</div>
      )}

      <div className="rounded-3xl glass p-6 space-y-4">
        <label className="inline-flex items-center gap-2 text-sm text-slate-200">
          Status
          <select
            value={filter}
            onChange={(e) => {
              setPage(0);
              setFilter(e.target.value);
            }}
            className="px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{plainStatusLabel(s)}</option>
            ))}
          </select>
        </label>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading…
          </div>
        ) : loadError && orders.length === 0 ? (
          <LoadErrorState what="orders" detail={loadError} onRetry={() => void load()} />
        ) : orders.length === 0 ? (
          <EmptyState
            title={filter ? `No ${plainStatusLabel(filter).toLowerCase()} orders yet.` : 'No orders yet.'}
            purpose={filter ? 'No order has this status. Choose “All” above to see every order.' : 'Paid orders and their status appear here once a visitor pays.'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-slate-400 border-b border-white/10">
                <tr>
                  {['Date', 'Customer', 'From', 'Amount', 'Status'].map((h) => (
                    <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>
                  ))}
                  <th scope="col" className="py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-b border-white/5 text-slate-200">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatSiteDateTime(o.createdAt, settings)}</td>
                    <td className="py-2 pr-4">{o.customerEmail ?? '—'}</td>
                    <td className="py-2 pr-4">
                      {o.plugin}
                      {o.reference ? <span className="text-slate-400"> · {o.reference}</span> : null}
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap">
                      {money(o.amountTotal, o.currency)}
                      <span className="block text-xs text-slate-400">via {paidVia(o)}</span>
                      {o.refundedAmount > 0 && <span className="block text-xs text-slate-400">refunded {money(o.refundedAmount, o.currency)}</span>}
                    </td>
                    <td className="py-2 pr-4">
                      {plainStatusLabel(o.status)}
                      {o.kind === 'subscription' && <span className="block text-xs text-slate-400">subscription: {o.subscriptionStatus ? plainStatusLabel(o.subscriptionStatus) : ''}{o.cancelAtPeriodEnd && ', cancels at period end'}</span>}
                      {!o.livemode && <span className="block text-xs text-slate-400">test</span>}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap space-x-2">
                      {(o.status === 'paid' || o.status === 'partially_refunded') && (
                        <button type="button" disabled={busy !== null} onClick={() => void refund(o)} className="px-2.5 py-1 rounded text-xs font-semibold bg-red-600 text-white disabled:opacity-50">
                          Refund
                        </button>
                      )}
                      {o.kind === 'subscription' && o.subscriptionStatus && o.subscriptionStatus !== 'canceled' && !o.cancelAtPeriodEnd && (
                        <button type="button" disabled={busy !== null} onClick={() => void cancel(o)} className="px-2.5 py-1 rounded text-xs font-semibold disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                          Cancel subscription
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between text-sm text-slate-300">
            <span>Page {page + 1} of {pages}</span>
            <span className="space-x-2">
              <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="px-3 py-1 rounded bg-slate-800 disabled:opacity-40">Previous</button>
              <button type="button" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1 rounded bg-slate-800 disabled:opacity-40">Next</button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
