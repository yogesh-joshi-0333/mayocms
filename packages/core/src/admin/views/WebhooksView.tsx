import { brandStyle, plainErrorMessage } from '../ui';
import { formatSiteDateTime } from '../../shared/site-date';
import { confirmDialog } from '../components/Dialog';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Loader2, Pencil, Plus, RotateCcw, Send, Trash2, Webhook, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { ModalKeys } from '../components/ModalKeys';

interface WebhookRecord {
  id: string;
  name: string;
  url: string;
  events: string[];
  isActive: boolean;
  createdAt: string;
}

interface Delivery {
  id: string;
  event: string;
  status: 'pending' | 'success' | 'failed';
  responseStatus: number | null;
  responseBody: string | null;
  attempts: number;
  payload: unknown;
  createdAt: string;
}

export const EVENT_LABELS: Record<string, string> = {
  save_post: 'Post saved',
  transition_post_status: 'Post status changed',
  deleted_post: 'Post deleted',
  wp_login: 'User signed in',
  user_register: 'User created',
  add_attachment: 'Media uploaded',
  activated_plugin: 'Plugin turned on',
  deactivated_plugin: 'Plugin turned off',
  comment_post: 'Comment added',
  form_submitted: 'Form sent',
  wp_logout: 'User signed out',
  switch_theme: 'Theme switched',
  record_created: 'Model record created',
  record_updated: 'Model record changed',
  record_deleted: 'Model record deleted',
  created_term: 'Category or tag created',
  delete_term: 'Category or tag deleted',
  transition_comment_status: 'Comment status changed',
  delete_comment: 'Comment deleted',
  edit_comment: 'Comment edited',
  profile_update: 'User profile updated',
  set_user_role: 'User role changed',
  delete_user: 'User deleted',
  password_reset: 'Password reset',
  delete_attachment: 'Media deleted',
  updated_option: 'Settings changed',
  'webhook:test': 'Test event',
  '*': 'Every event',
};

/** Why a send failed when the receiver never answered, in plain words. */
export function sendFailure(reason: string): string {
  if (/ENOTFOUND|EAI_AGAIN/.test(reason)) return 'This address was not found. Check the receiver URL.';
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(reason)) return 'The receiver is not accepting connections. Check that it is running.';
  if (/timed? ?out|ETIMEDOUT|abort/i.test(reason)) return 'The receiver took too long to answer.';
  if (/cert|SSL|TLS/i.test(reason)) return 'The receiver has a problem with its security certificate (HTTPS).';
  if (/ECONNRESET|EPIPE|socket hang up/.test(reason)) return 'The receiver closed the connection without answering.';
  return reason;
}

/** The log opens under the list: bring it into view. */
const showLogSection = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });

const input = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = (await res.json().catch(() => null)) as { data?: T; error?: { message: string } } | null;
  if (!res.ok || !json?.data) throw new Error(json?.error?.message ?? 'Request failed.');
  return json.data;
}

export function WebhooksView({ settings }: { settings: SiteBrandingSettings }) {
  const [hooks, setHooks] = useState<WebhookRecord[]>([]);
  const [events, setEvents] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<WebhookRecord | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<string[]>(['save_post']);
  const [secret, setSecret] = useState<string | null>(null);
  const [logFor, setLogFor] = useState<WebhookRecord | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [logPage, setLogPage] = useState(1);
  const [logTotalPages, setLogTotalPages] = useState(1);
  const [logTotal, setLogTotal] = useState(0);
  const [logError, setLogError] = useState<string | null>(null);
  const [logStats, setLogStats] = useState<{ total: number; byStatus: { pending: number; success: number; failed: number }; successRate: number | null } | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<{ name: string; secret: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api<{ items: WebhookRecord[]; supportedEvents: string[] }>('/api/v1/webhooks?limit=500');
      setHooks(data.items);
      setEvents(data.supportedEvents);
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load webhooks.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (work: () => Promise<void>, done?: string) => {
    setError(null);
    setNotice(null);
    try {
      await work();
      if (done) setNotice(done);
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'Something went wrong.'));
    }
  };

  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  /** The same form makes a new webhook (`null`) and changes one. */
  const openForm = (hook: WebhookRecord | null) => {
    setError(null);
    setSecret(null);
    setEditing(hook);
    setName(hook?.name ?? '');
    setUrl(hook?.url ?? '');
    setPicked(hook?.events ?? ['save_post']);
    setShowCreate(true);
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (editing) {
      void run(async () => {
        await api(`/api/v1/webhooks/${editing.id}`, json('PUT', { name, url, events: picked }));
        setShowCreate(false);
      }, `Saved "${name}".`);
      return;
    }
    void run(async () => {
      const created = await api<{ secret: string }>('/api/v1/webhooks', json('POST', { name, url, events: picked }));
      setSecret(created.secret);
    });
  };

  const LOG_PAGE_SIZE = 20;
  const showLog = async (hook: WebhookRecord, page = 1) => {
    setLogFor(hook);
    setLogError(null);
    try {
      const res = await fetch(`/api/v1/webhooks/${hook.id}/deliveries?page=${page}&limit=${LOG_PAGE_SIZE}`);
      const body = (await res.json()) as { data?: { items: Delivery[] }; meta?: { pagination?: { total: number; totalPages: number } } };
      if (!res.ok || !body.data) throw new Error('load failed');
      setDeliveries(body.data.items);
      setLogPage(page);
      setLogTotalPages(body.meta?.pagination?.totalPages ?? 1);
      setLogTotal(body.meta?.pagination?.total ?? body.data.items.length);
      setLogStats((await api<{ stats: typeof logStats }>(`/api/v1/webhooks/${hook.id}/stats`)).stats);
    } catch {
      setDeliveries([]);
      setLogError('Could not load the delivery log.');
    }
  };

  // A delivery that was just queued shows its result without a click.
  useEffect(() => {
    if (!logFor || !deliveries.some((d) => d.status === 'pending' && Date.now() - Date.parse(d.createdAt) < 60_000)) return;
    const timer = setTimeout(() => void showLog(logFor, logPage), 2000);
    return () => clearTimeout(timer);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Webhook className="w-6 h-6" aria-hidden="true" /> Webhooks
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Send a signed HTTP request to another service (Zapier, Slack, your own app) when something happens on your site.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openForm(null)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New webhook
        </button>
      </div>

      {error && !showCreate && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}
      {rotatedSecret && (
        <div role="status" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm space-y-2">
          <p>New signing secret for “{rotatedSecret.name}”. Copy it now; it won't be shown again, and the old secret no longer works.</p>
          <input readOnly aria-label="New signing secret" value={rotatedSecret.secret} onFocus={(e) => e.currentTarget.select()} className={`${input} font-mono text-xs`} />
          <button type="button" onClick={() => setRotatedSecret(null)} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">Done</button>
        </div>
      )}

      {loading && hooks.length === 0 ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      ) : loadError && hooks.length === 0 ? (
        <LoadErrorState what="webhooks" detail={loadError} onRetry={() => void load()} />
      ) : hooks.length === 0 ? (
        <EmptyState title="No webhooks yet." purpose="A webhook tells another service when posts are saved, users sign up, and more. Create the first one." />
      ) : (
        <ul className="space-y-3">
          {hooks.map((hook) => (
            <li key={hook.id} className="rounded-3xl glass p-5 flex flex-wrap items-center gap-4 justify-between">
              <div className="min-w-0">
                <p className="text-base font-bold text-slate-100">{hook.name}</p>
                <p className="text-xs font-mono text-slate-400 truncate">{hook.url}</p>
                <p className="text-xs text-slate-300 mt-1">{hook.events.map((e) => EVENT_LABELS[e] ?? e).join(', ')}</p>
                {!hook.isActive && <p className="text-xs text-amber-300 mt-1">Off: nothing is sent. Mayo also turns a webhook off after several failed deliveries in a row; the delivery log says why.</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    checked={hook.isActive}
                    onChange={(e) => void run(() => api(`/api/v1/webhooks/${hook.id}`, json('PUT', { isActive: e.target.checked })).then(() => undefined))}
                  />
                  On
                </label>
                <BusyButton
                  type="button"
                  onClick={() => run(async () => { await api(`/api/v1/webhooks/${hook.id}/test`, { method: 'POST' }); await showLog(hook); }, 'Test sent. The delivery log below shows the answer.')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" /> Send test
                </BusyButton>
                <BusyButton
                  type="button"
                  onClick={async () => {
                    if (await confirmDialog({ title: `Change the secret for "${hook.name}"?`, message: 'The receiver must be updated with the new secret, or it will reject deliveries.', confirmText: 'Change secret' }))
                      void run(async () => {
                        const rotated = await api<{ secret: string }>(`/api/v1/webhooks/${hook.id}/rotate-secret`, { method: 'POST' });
                        setRotatedSecret({ name: hook.name, secret: rotated.secret });
                      });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                >
                  <KeyRound className="w-3.5 h-3.5" aria-hidden="true" /> New secret
                </BusyButton>
                <button type="button" onClick={() => void showLog(hook)} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">
                  Delivery log
                </button>
                <button type="button" onClick={() => openForm(hook)} aria-label={`Edit webhook ${hook.name}`} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800">
                  <Pencil className="w-4 h-4" aria-hidden="true" />
                </button>
                <BusyButton
                  type="button"
                  aria-label={`Delete webhook ${hook.name}`}
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete the webhook "${hook.name}"?`, message: 'It stops receiving events at once.', confirmText: 'Delete', danger: true })) void run(() => api(`/api/v1/webhooks/${hook.id}`, { method: 'DELETE' }).then(() => undefined), 'Webhook deleted.');
                  }}
                  className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </BusyButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      {logFor && (
        <section key={logFor.id} ref={showLogSection} aria-labelledby="delivery-log" className="rounded-3xl glass p-6 space-y-3 scroll-mt-24">
          <div className="flex items-center justify-between">
            <h2 id="delivery-log" className="text-lg font-bold text-slate-100">Delivery log — {logFor.name}</h2>
            <span className="flex items-center gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                onClick={() =>
                  void run(async () => {
                    await api(`/api/v1/webhooks/${logFor.id}/deliveries/purge`, json('POST', { olderThanDays: 30 }));
                    await showLog(logFor);
                  }, 'Old finished deliveries removed.')
                }
              >
                Remove finished older than 30 days
              </button>
              <button type="button" onClick={() => setLogFor(null)} className="text-slate-400 hover:text-slate-50" aria-label="Close delivery log">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </span>
          </div>
          {logStats && logStats.total > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
              <span>
                {logStats.byStatus.success} delivered, {logStats.byStatus.failed} failed, {logStats.byStatus.pending} waiting
                {logStats.successRate !== null ? ` (${Math.round(logStats.successRate * 100)}% success)` : ''}
              </span>
              {logStats.byStatus.failed > 0 && logFor.isActive && (
                <button
                  type="button"
                  onClick={() =>
                    void run(async () => {
                      await api(`/api/v1/webhooks/${logFor.id}/deliveries/redeliver-failed`, json('POST', { limit: 25 }));
                      await showLog(logFor);
                    }, 'Failed deliveries queued again.')
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Resend failed
                </button>
              )}
            </div>
          )}
          {logError ? (
            <p role="alert" className="text-sm text-red-400">{logError}</p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-slate-400">Nothing sent yet.</p>
          ) : (
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-slate-400 text-left">
                <tr>
                  <th className="py-2">When</th>
                  <th>Event</th>
                  <th>Result</th>
                  <th>Attempts</th>
                  <th>Payload</th>
                  <th><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id} className="border-t border-slate-800">
                    <td className="py-2 text-slate-300 whitespace-nowrap">{formatSiteDateTime(d.createdAt, settings)}</td>
                    <td className="text-slate-200">{EVENT_LABELS[d.event] ?? d.event}</td>
                    <td className={d.status === 'success' ? 'text-emerald-300' : d.status === 'failed' ? 'text-red-300' : 'text-slate-300'}>
                      {d.status === 'pending' ? 'Waiting' : d.status === 'success' ? 'Delivered' : 'Failed'}
                      {d.responseStatus ? ` (HTTP ${d.responseStatus})` : ''}
                      {d.status === 'failed' && !d.responseStatus && d.responseBody && <span className="block text-xs text-slate-400 max-w-xs">{sendFailure(d.responseBody)}</span>}
                    </td>
                    <td className="text-slate-300">{d.attempts}</td>
                    <td className="text-slate-300">
                      <details>
                        <summary className="cursor-pointer text-xs">View</summary>
                        <pre className="text-xs whitespace-pre-wrap break-all max-w-md">{JSON.stringify(d.payload, null, 2)}</pre>
                        {d.responseBody && <p className="text-xs text-slate-400 mt-1">{d.responseStatus ? 'Receiver said' : 'Technical detail'}: {d.responseBody}</p>}
                      </details>
                    </td>
                    <td>
                      <BusyButton
                        type="button"
                        aria-label={`Send delivery again (${EVENT_LABELS[d.event] ?? d.event})`}
                        onClick={() =>
                          run(async () => {
                            await api(`/api/v1/webhooks/${logFor.id}/deliveries/${d.id}/redeliver`, { method: 'POST' });
                            await showLog(logFor, logPage);
                          }, 'Delivery queued again.')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Send again
                      </BusyButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
          {logTotalPages > 1 && (
            <nav aria-label="Delivery log pages" className="flex items-center gap-3 text-sm text-slate-300">
              <button
                type="button"
                disabled={logPage <= 1}
                onClick={() => logFor && void showLog(logFor, logPage - 1)}
                className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                Page {logPage} of {logTotalPages} ({logTotal} deliveries)
              </span>
              <button
                type="button"
                disabled={logPage >= logTotalPages}
                onClick={() => logFor && void showLog(logFor, logPage + 1)}
                className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-40"
              >
                Next
              </button>
            </nav>
          )}
        </section>
      )}

      {showCreate && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
          <div role="dialog" aria-modal="true" aria-labelledby="new-webhook-title" className="max-w-lg w-full rounded-3xl glass-strong p-6 shadow-2xl my-8">
            <ModalKeys onClose={() => setShowCreate(false)} error={error} />
            <div className="flex items-center justify-between mb-4">
              <h2 id="new-webhook-title" className="text-lg font-bold text-slate-100">{editing ? 'Edit webhook' : 'New webhook'}</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-50" aria-label="Close">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            {secret ? (
              <div role="status" className="space-y-3 text-sm text-slate-200">
                <p>Webhook created. This is its signing secret. Copy it now; it won't be shown again.</p>
                <input readOnly aria-label="Signing secret" value={secret} onFocus={(e) => e.currentTarget.select()} className={`${input} font-mono text-xs`} />
                <p className="text-xs text-slate-400">Each request carries an <code>X-Mayo-Signature-256</code> header signed with this secret (HMAC-SHA256), so the receiver can check it came from your site.</p>
                <div className="flex justify-end">
                  <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded text-sm font-semibold" style={brandStyle(settings.adminColor)}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSave} className="space-y-4">
                <div>
                  <label htmlFor="webhook-name" className="block text-xs font-medium text-slate-300 mb-1">Name</label>
                  <input id="webhook-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Slack: new posts" className={input} />
                </div>
                <div>
                  <label htmlFor="webhook-url" className="block text-xs font-medium text-slate-300 mb-1">Receiver URL</label>
                  <input id="webhook-url" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://hooks.example.com/mayo" className={`${input} font-mono`} />
                </div>
                <fieldset>
                  <legend className="block text-xs font-medium text-slate-300 mb-2">Send when</legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {events
                      .filter((ev) => ev !== 'webhook:test')
                      .map((ev) => (
                        <label key={ev} className="flex items-center gap-2 text-sm text-slate-200">
                          <input
                            type="checkbox"
                            checked={picked.includes(ev)}
                            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, ev] : p.filter((x) => x !== ev)))}
                          />
                          {EVENT_LABELS[ev] ?? ev}
                        </label>
                      ))}
                  </div>
                </fieldset>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">Cancel</button>
                  <button type="submit" disabled={picked.length === 0} className="px-4 py-2 rounded text-sm font-semibold disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                    {editing ? 'Save' : 'Create webhook'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
