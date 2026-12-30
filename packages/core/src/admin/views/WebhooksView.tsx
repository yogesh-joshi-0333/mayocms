import { brandStyle } from '../ui';
import { confirmDialog } from '../components/Dialog';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Loader2, Plus, RotateCcw, Send, Trash2, Webhook, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { EmptyState } from '../components/EmptyState';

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

const EVENT_LABELS: Record<string, string> = {
  save_post: 'Post saved',
  transition_post_status: 'Post status changed',
  deleted_post: 'Post deleted',
  wp_login: 'User signed in',
  user_register: 'User created',
  add_attachment: 'Media uploaded',
  activated_plugin: 'Plugin turned on',
  deactivated_plugin: 'Plugin turned off',
  record_created: 'Model record created',
  record_updated: 'Model record changed',
  record_deleted: 'Model record deleted',
  'webhook:test': 'Test event',
  '*': 'Every event',
};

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
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<string[]>(['save_post']);
  const [secret, setSecret] = useState<string | null>(null);
  const [logFor, setLogFor] = useState<WebhookRecord | null>(null);
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<{ name: string; secret: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<{ items: WebhookRecord[]; supportedEvents: string[] }>('/api/v1/webhooks?limit=500');
      setHooks(data.items);
      setEvents(data.supportedEvents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load webhooks.');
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
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const created = await api<{ secret: string }>('/api/v1/webhooks', json('POST', { name, url, events: picked }));
      setSecret(created.secret);
      setName('');
      setUrl('');
      setPicked(['save_post']);
    });
  };

  const showLog = async (hook: WebhookRecord) => {
    setLogFor(hook);
    setLogError(null);
    try {
      setDeliveries((await api<{ items: Delivery[] }>(`/api/v1/webhooks/${hook.id}/deliveries`)).items);
    } catch {
      setDeliveries([]);
      setLogError('Could not load the delivery log.');
    }
  };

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
          onClick={() => {
            setSecret(null);
            setShowCreate(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New webhook
        </button>
      </div>

      {error && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}
      {rotatedSecret && (
        <div role="status" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm space-y-2">
          <p>New signing secret for “{rotatedSecret.name}”. Copy it now; it won't be shown again, and the old secret no longer works.</p>
          <input readOnly aria-label="New signing secret" value={rotatedSecret.secret} onFocus={(e) => e.currentTarget.select()} className={`${input} font-mono text-xs`} />
          <button type="button" onClick={() => setRotatedSecret(null)} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">Done</button>
        </div>
      )}

      {loading ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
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
                <button
                  type="button"
                  onClick={() => void run(() => api(`/api/v1/webhooks/${hook.id}/test`, { method: 'POST' }).then(() => undefined), 'Test event queued. Check the delivery log in a few seconds.')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" /> Send test
                </button>
                <button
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
                </button>
                <button type="button" onClick={() => void showLog(hook)} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">
                  Delivery log
                </button>
                <button
                  type="button"
                  aria-label={`Delete webhook ${hook.name}`}
                  onClick={async () => {
                    if (await confirmDialog({ title: `Delete the webhook "${hook.name}"?`, message: 'It stops receiving events at once.', confirmText: 'Delete', danger: true })) void run(() => api(`/api/v1/webhooks/${hook.id}`, { method: 'DELETE' }).then(() => undefined), 'Webhook deleted.');
                  }}
                  className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {logFor && (
        <section aria-labelledby="delivery-log" className="rounded-3xl glass p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 id="delivery-log" className="text-lg font-bold text-slate-100">Delivery log — {logFor.name}</h2>
            <button type="button" onClick={() => setLogFor(null)} className="text-slate-400 hover:text-slate-50" aria-label="Close delivery log">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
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
                    <td className="py-2 text-slate-300">{new Date(d.createdAt).toLocaleString()}</td>
                    <td className="text-slate-200">{EVENT_LABELS[d.event] ?? d.event}</td>
                    <td className={d.status === 'success' ? 'text-emerald-300' : d.status === 'failed' ? 'text-red-300' : 'text-slate-300'}>
                      {d.status === 'pending' ? 'Waiting' : d.status === 'success' ? 'Delivered' : 'Failed'}
                      {d.responseStatus ? ` (HTTP ${d.responseStatus})` : ''}
                    </td>
                    <td className="text-slate-300">{d.attempts}</td>
                    <td className="text-slate-300">
                      <details>
                        <summary className="cursor-pointer text-xs">View</summary>
                        <pre className="text-xs whitespace-pre-wrap break-all max-w-md">{JSON.stringify(d.payload, null, 2)}</pre>
                        {d.responseBody && <p className="text-xs text-slate-400 mt-1">Receiver said: {d.responseBody}</p>}
                      </details>
                    </td>
                    <td>
                      <button
                        type="button"
                        aria-label={`Send delivery again (${EVENT_LABELS[d.event] ?? d.event})`}
                        onClick={() =>
                          void run(async () => {
                            await api(`/api/v1/webhooks/${logFor.id}/deliveries/${d.id}/redeliver`, { method: 'POST' });
                            await showLog(logFor);
                          }, 'Delivery queued again.')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Send again
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </section>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
          <div role="dialog" aria-modal="true" aria-labelledby="new-webhook-title" className="max-w-lg w-full rounded-3xl glass-strong p-6 shadow-2xl my-8">
            <div className="flex items-center justify-between mb-4">
              <h2 id="new-webhook-title" className="text-lg font-bold text-slate-100">New webhook</h2>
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
              <form onSubmit={handleCreate} className="space-y-4">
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
                    Create webhook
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
