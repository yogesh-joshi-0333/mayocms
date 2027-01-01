import { NumberInput } from '../components/NumberInput';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loader2, Save, ScrollText } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { adminDateTime } from '../admin-dates';

type Mode = 'off' | 'read' | 'proposals' | 'direct';
interface Policy {
  site: Mode;
  roles: Record<string, Mode>;
}
interface ToolInfo {
  name: string;
  description: string;
  kind: 'read' | 'write';
  permission: string | null;
  lowRisk?: boolean;
  backup?: string;
}
interface AuditEntry {
  id: string;
  createdAt: string;
  username: string | null;
  via: string;
  tool: string;
  inputSummary: string | null;
  outcome: string;
  detail: string | null;
  proposalId: string | null;
}

const MODE_LABEL: Record<Mode, string> = {
  off: 'Off: no AI tools',
  read: 'Read only',
  proposals: 'Proposals: every change waits for review',
  direct: 'Direct for low-risk tools (posts), proposals for the rest',
};
const OUTCOMES = ['ok', 'proposal', 'denied', 'error', 'approved', 'rejected', 'undone'];
const VIAS = ['mcp', 'rest', 'cli', 'admin', 'assistant'];
const PAGE = 50;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = (await res.json()) as { success: boolean; data?: T; error?: { message: string } };
  if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Request failed.');
  return json.data as T;
}

const selectClass = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

export function AiSettingsView({ settings }: { settings: SiteBrandingSettings }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [roles, setRoles] = useState<Array<{ id: string; name: string }>>([]);
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const [filters, setFilters] = useState({ tool: '', user: '', outcome: '', via: '' });
  const [page, setPage] = useState(1);
  const [audit, setAudit] = useState<{ items: AuditEntry[]; total: number }>({ items: [], total: 0 });
  const [auditLoading, setAuditLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const [p, t] = await Promise.all([
          call<{ policy: Policy; roles: Array<{ id: string; name: string }> }>('/api/v1/ai/policy'),
          call<{ items: ToolInfo[] }>('/api/v1/ai/tools'),
        ]);
        setPolicy(p.policy);
        setRoles(p.roles);
        setTools(t.items);
      } catch (err) {
        setError(plainErrorMessage(err, 'Unable to load the AI policy.'));
      }
    })();
  }, []);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(PAGE) });
      for (const [k, v] of Object.entries(filters)) if (v.trim()) qs.set(k, v.trim());
      setAudit(await call<{ items: AuditEntry[]; total: number }>(`/api/v1/ai/audit?${qs.toString()}`));
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load the audit log.'));
    } finally {
      setAuditLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const savePolicy = async (e: FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const data = await call<{ policy: Policy }>('/api/v1/ai/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(policy),
      });
      setPolicy(data.policy);
      setSaved(true);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to save the AI policy.'));
    } finally {
      setSaving(false);
    }
  };

  const setFilter = (k: keyof typeof filters, v: string) => {
    setPage(1);
    setFilters((f) => ({ ...f, [k]: v }));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <ScrollText className="w-6 h-6 text-blue-400" aria-hidden="true" /> AI Policy &amp; Log
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          What AI assistants may do on this site (MCP, the AI tools API, <code>X-Mayo-AI</code> callers and application passwords named &quot;AI …&quot;), and a log of every AI tool call.
          AI tools always work with the signed-in user&apos;s permissions.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <form onSubmit={(e) => void savePolicy(e)} className="rounded-3xl glass p-6 space-y-4" aria-labelledby="ai-policy-title">
        <h2 id="ai-policy-title" className="text-base font-bold text-slate-100">Policy</h2>
        {!policy ? (
          <p className="text-sm text-slate-400">{error ? 'The policy did not load. Reload the page to try again.' : 'Loading policy...'}</p>
        ) : (
          <>
            <div className="max-w-md">
              <label htmlFor="ai-policy-site" className="block text-sm font-medium text-slate-200 mb-1">Whole site</label>
              <select id="ai-policy-site" value={policy.site} onChange={(e) => setPolicy({ ...policy, site: e.target.value as Mode })} className={selectClass}>
                {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
                  <option key={m} value={m}>{MODE_LABEL[m]}</option>
                ))}
              </select>
            </div>
            <fieldset>
              <legend className="text-sm font-medium text-slate-200 mb-2">Per role (can only be stricter than the whole site)</legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {roles.map((r) => (
                  <div key={r.id}>
                    <label htmlFor={`ai-policy-role-${r.id}`} className="block text-sm text-slate-300 mb-1">{r.name}</label>
                    <select
                      id={`ai-policy-role-${r.id}`}
                      value={policy.roles[r.id] ?? ''}
                      onChange={(e) => {
                        const roles2 = { ...policy.roles };
                        if (e.target.value) roles2[r.id] = e.target.value as Mode;
                        else delete roles2[r.id];
                        setPolicy({ ...policy, roles: roles2 });
                      }}
                      className={selectClass}
                    >
                      <option value="">Same as the whole site</option>
                      {(Object.keys(MODE_LABEL) as Mode[]).map((m) => (
                        <option key={m} value={m}>{MODE_LABEL[m]}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </fieldset>
            <div className="flex items-center justify-end gap-3">
              {saved && <span role="status" className="text-sm text-emerald-300">Saved.</span>}
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                style={brandStyle(settings.adminColor)}
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />} Save policy
              </button>
            </div>
          </>
        )}
      </form>

      <AssistantSettingsCard settings={settings} />

      <details className="rounded-3xl glass p-6">
        <summary className="cursor-pointer text-base font-bold text-slate-100">AI tools ({tools.length})</summary>
        <div className="overflow-x-auto mt-4" tabIndex={0} role="region" aria-label="Tools">
          <table className="w-full text-sm">
            <caption className="sr-only">AI tools</caption>
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-800">
                <th scope="col" className="py-2 pr-3 font-medium">Tool</th>
                <th scope="col" className="py-2 pr-3 font-medium">Kind</th>
                <th scope="col" className="py-2 pr-3 font-medium">Needs</th>
                <th scope="col" className="py-2 font-medium">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 align-top">
              {tools.map((t) => (
                <tr key={t.name}>
                  <td className="py-2 pr-3 font-mono text-slate-100">{t.name}</td>
                  <td className="py-2 pr-3 text-slate-300">{t.kind === 'write' ? `write${t.lowRisk ? ' (low risk)' : ''}${t.backup === 'full' ? ', full backup' : ''}` : 'read'}</td>
                  <td className="py-2 pr-3 font-mono text-slate-300">{t.permission ?? 'signed in'}</td>
                  <td className="py-2 text-slate-400">{t.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <section className="rounded-3xl glass p-6 space-y-4" aria-labelledby="ai-audit-title">
        <h2 id="ai-audit-title" className="text-base font-bold text-slate-100">Audit log</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label htmlFor="ai-audit-tool" className="block text-sm text-slate-300 mb-1">Tool</label>
            <select id="ai-audit-tool" value={filters.tool} onChange={(e) => setFilter('tool', e.target.value)} className={selectClass}>
              <option value="">All</option>
              {tools.map((t) => (
                <option key={t.name} value={t.name}>{t.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-audit-user" className="block text-sm text-slate-300 mb-1">User (login)</label>
            <input id="ai-audit-user" type="text" value={filters.user} onChange={(e) => setFilter('user', e.target.value)} className={selectClass} />
          </div>
          <div>
            <label htmlFor="ai-audit-outcome" className="block text-sm text-slate-300 mb-1">Result</label>
            <select id="ai-audit-outcome" value={filters.outcome} onChange={(e) => setFilter('outcome', e.target.value)} className={selectClass}>
              <option value="">All</option>
              {OUTCOMES.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-audit-via" className="block text-sm text-slate-300 mb-1">Via</label>
            <select id="ai-audit-via" value={filters.via} onChange={(e) => setFilter('via', e.target.value)} className={selectClass}>
              <option value="">All</option>
              {VIAS.map((v) => (
                <option key={v} value={v}>{v}</option>
              ))}
            </select>
          </div>
        </div>

        {auditLoading ? (
          <p className="text-sm text-slate-400">Loading audit log...</p>
        ) : audit.items.length === 0 ? (
          <p className="text-sm text-slate-400">No AI activity recorded.</p>
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Tool call log">
            <table className="w-full text-sm">
              <caption className="sr-only">AI audit log, newest first</caption>
              <thead>
                <tr className="text-left text-slate-400 border-b border-slate-800">
                  <th scope="col" className="py-2 pr-3 font-medium">When</th>
                  <th scope="col" className="py-2 pr-3 font-medium">User</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Tool</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Result</th>
                  <th scope="col" className="py-2 font-medium">Input / detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 align-top">
                {audit.items.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2 pr-3 text-slate-400 whitespace-nowrap">{adminDateTime(a.createdAt)}</td>
                    <td className="py-2 pr-3 text-slate-300">{a.username ?? '—'} <span className="text-slate-500">via {a.via}</span></td>
                    <td className="py-2 pr-3 font-mono text-slate-100">{a.tool}</td>
                    <td className="py-2 pr-3 text-slate-300">
                      {a.outcome}
                      {a.proposalId && <span className="block text-xs text-slate-500 font-mono break-all">proposal {a.proposalId}</span>}
                    </td>
                    <td className="py-2 text-slate-400 break-all">
                      {a.inputSummary && <code className="block">{a.inputSummary}</code>}
                      {a.detail && <span className="block text-slate-300">{a.detail}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between text-sm text-slate-400">
          <span>{audit.total} entries</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-50">
              Previous
            </button>
            <button type="button" disabled={page * PAGE >= audit.total} onClick={() => setPage((p) => p + 1)} className="px-3 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-50">
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

interface AssistantForm {
  provider: 'openai' | 'anthropic';
  baseUrl: string;
  model: string;
  maxSteps: number;
  maxTokens: number;
  timeoutSeconds: number;
  rateLimitPerMinute: number;
}
interface AssistantState {
  settings: (AssistantForm & { keyLast4: string | null }) | null;
  hasKey: boolean;
  secretKeyConfigured: boolean;
}

const EMPTY_FORM: AssistantForm = { provider: 'openai', baseUrl: '', model: '', maxSteps: 6, maxTokens: 1024, timeoutSeconds: 60, rateLimitPerMinute: 10 };

/** Bring-your-own-key assistant settings. The API key is write-only: the server returns its last 4 characters. */
function AssistantSettingsCard({ settings }: { settings: SiteBrandingSettings }) {
  const [state, setState] = useState<AssistantState | null>(null);
  const [form, setForm] = useState<AssistantForm>(EMPTY_FORM);
  const [apiKey, setApiKey] = useState('');
  const [removeKey, setRemoveKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const apply = (data: AssistantState) => {
    setState(data);
    if (data.settings) {
      const { keyLast4: _k, ...rest } = data.settings;
      setForm(rest);
    }
  };

  useEffect(() => {
    void call<AssistantState>('/api/v1/ai/assistant/settings').then(apply, (err: unknown) => setError(plainErrorMessage(err, 'Unable to load assistant settings.')));
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const body = { ...form, ...(removeKey ? { apiKey: '' } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}) };
      apply(await call<AssistantState>('/api/v1/ai/assistant/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
      setApiKey('');
      setRemoveKey(false);
      setSaved(true);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to save assistant settings.'));
    } finally {
      setSaving(false);
    }
  };

  const num = (k: keyof AssistantForm, label: string, min: number, max: number) => (
    <div>
      <label htmlFor={`assistant-${k}`} className="block text-sm text-slate-300 mb-1">{label}</label>
      <NumberInput id={`assistant-${k}`} min={min} max={max} value={Number(form[k])} onChange={(n) => setForm({ ...form, [k]: n })} className={selectClass} />
    </div>
  );

  return (
    <form onSubmit={(e) => void save(e)} className="rounded-3xl glass p-6 space-y-4" aria-labelledby="assistant-title">
      <div>
        <h2 id="assistant-title" className="text-base font-bold text-slate-100">Assistant</h2>
        <p className="text-sm text-slate-400 mt-1">
          The built-in assistant (Admin → AI Assistant and <code>mayo ai</code>) uses your own provider key. The key is encrypted on the server and never shown again.
        </p>
      </div>
      {state && !state.secretKeyConfigured && (
        <div role="alert" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm">
          MAYO_SECRET_KEY is not set in the site .env (at least 32 random characters), so an API key cannot be stored. Add it and restart Mayo. A local server without a key still works.
        </div>
      )}
      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="assistant-provider" className="block text-sm text-slate-300 mb-1">API format</label>
          <select id="assistant-provider" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as AssistantForm['provider'] })} className={selectClass}>
            <option value="openai">OpenAI-compatible chat completions (also local servers)</option>
            <option value="anthropic">Anthropic Messages API</option>
          </select>
        </div>
        <div>
          <label htmlFor="assistant-model" className="block text-sm text-slate-300 mb-1">Model</label>
          <input id="assistant-model" type="text" required value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} className={selectClass} />
        </div>
        <div>
          <label htmlFor="assistant-base" className="block text-sm text-slate-300 mb-1">Base URL (empty = the provider default)</label>
          <input
            id="assistant-base"
            type="url"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            placeholder={form.provider === 'openai' ? 'https://api.openai.com/v1 or http://localhost:11434/v1' : 'https://api.anthropic.com'}
            className={`${selectClass} font-mono`}
          />
        </div>
        <div>
          <label htmlFor="assistant-key" className="block text-sm text-slate-300 mb-1">API key</label>
          <input
            id="assistant-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            disabled={removeKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={state?.hasKey ? `Stored, ends in ${state.settings?.keyLast4 ?? '????'}. Leave empty to keep it.` : 'Not set'}
            className={`${selectClass} font-mono`}
          />
          {state?.hasKey && (
            <label className="mt-2 flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey(e.target.checked)} /> Remove the stored key
            </label>
          )}
        </div>
        {num('maxSteps', 'Tool steps per turn (1–10)', 1, 10)}
        {num('maxTokens', 'Max tokens per reply (64–8192)', 64, 8192)}
        {num('timeoutSeconds', 'Provider timeout in seconds (5–300)', 5, 300)}
        {num('rateLimitPerMinute', 'Requests per user per minute (1–120)', 1, 120)}
      </div>
      <div className="flex items-center justify-end gap-3">
        {saved && <span role="status" className="text-sm text-emerald-300">Saved.</span>}
        <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />} Save assistant
        </button>
      </div>
    </form>
  );
}
