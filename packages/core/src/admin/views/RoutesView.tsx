import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Loader2, Pencil, Plus, Route as RouteIcon, Trash2, X } from 'lucide-react';
import { brandStyle } from '../ui';
import type { SiteBrandingSettings } from '../types';

type Action = 'show' | 'list' | 'page' | 'redirect' | 'create' | 'json';

interface Rules {
  login: boolean;
  loginRedirect: boolean;
  roles: string[];
  memberFields: string[];
  rateLimit: number;
  cacheTtl: number;
  cors: string[];
  headers: Array<{ name: string; value: string }>;
}

interface SiteRoute {
  id: string;
  method: 'GET' | 'POST';
  path: string;
  action: Action;
  model?: string;
  target?: string;
  status?: 301 | 302;
  view?: string;
  title?: string;
  pageSize?: number;
  sort?: string;
  fields?: string[];
  rules: Rules;
}

interface ModelInfo {
  slug: string;
  label: string;
  fields: Array<{ name: string; label: string; type: string }>;
}

interface Draft {
  id: string | null;
  path: string;
  action: Action;
  model: string;
  target: string;
  status: 301 | 302;
  view: string;
  title: string;
  pageSize: string;
  sort: string;
  fields: string[];
  rules: Rules;
  /** Text forms of list rules. */
  roles: string;
  cors: string;
  headers: string;
}

const ACTIONS: Array<{ value: Action; label: string }> = [
  { value: 'list', label: 'List records of a model' },
  { value: 'show', label: 'Show one record (by slug or id)' },
  { value: 'page', label: 'Show an existing page or post' },
  { value: 'redirect', label: 'Redirect' },
  { value: 'create', label: 'Form that creates a record' },
  { value: 'json', label: 'JSON API for a model' },
];
const USES_MODEL: Action[] = ['show', 'list', 'create', 'json'];
const EMPTY_RULES: Rules = { login: false, loginRedirect: false, roles: [], memberFields: [], rateLimit: 0, cacheTtl: 0, cors: [], headers: [] };
const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const labelCls = 'block text-sm font-medium text-slate-200 mb-1';

function toDraft(r: SiteRoute | null): Draft {
  const rules = r?.rules ?? EMPTY_RULES;
  return {
    id: r?.id ?? null,
    path: r?.path ?? '',
    action: r?.action ?? 'list',
    model: r?.model ?? '',
    target: r?.target ?? '',
    status: r?.status ?? 302,
    view: r?.view ?? '',
    title: r?.title ?? '',
    pageSize: r?.pageSize ? String(r.pageSize) : '',
    sort: r?.sort ?? '',
    fields: r?.fields ?? [],
    rules,
    roles: rules.roles.join(', '),
    cors: rules.cors.join('\n'),
    headers: rules.headers.map((h) => `${h.name}: ${h.value}`).join('\n'),
  };
}

const lines = (text: string) => text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

function toBody(d: Draft) {
  const usesModel = USES_MODEL.includes(d.action);
  return {
    method: d.action === 'create' ? 'POST' : 'GET',
    path: d.path.trim(),
    action: d.action,
    ...(usesModel && d.model ? { model: d.model } : {}),
    ...(['page', 'redirect', 'create'].includes(d.action) && d.target.trim() ? { target: d.target.trim() } : {}),
    ...(d.action === 'redirect' ? { status: d.status } : {}),
    ...(d.view && d.action !== 'redirect' && d.action !== 'json' ? { view: d.view } : {}),
    ...(d.title.trim() ? { title: d.title.trim() } : {}),
    ...((d.action === 'list' || d.action === 'json') && d.pageSize ? { pageSize: Number(d.pageSize) } : {}),
    ...((d.action === 'list' || d.action === 'json') && d.sort ? { sort: d.sort } : {}),
    ...(d.action === 'create' && d.fields.length ? { fields: d.fields } : {}),
    rules: {
      ...d.rules,
      memberFields: usesModel ? d.rules.memberFields : [],
      roles: lines(d.roles),
      cors: d.action === 'json' ? lines(d.cors) : [],
      headers: d.headers
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => ({ name: l.slice(0, l.indexOf(':')).trim(), value: l.slice(l.indexOf(':') + 1).trim() })),
    },
  };
}

export function RoutesView({ settings }: { settings: SiteBrandingSettings }) {
  const [items, setItems] = useState<SiteRoute[]>([]);
  const [views, setViews] = useState<string[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [roles, setRoles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [template, setTemplate] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/routes');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: SiteRoute[]; views: string[]; models: ModelInfo[]; roles: string[] };
        error?: { message: string };
      };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Failed to load routes.');
      setItems(json.data.items);
      setViews(json.data.views);
      setModels(json.data.models);
      setRoles(json.data.roles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load routes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Show the generated template for the chosen action and model (copy it into views/ to customise).
  const action = draft?.action;
  const modelSlug = draft?.model;
  useEffect(() => {
    if (!action || (USES_MODEL.includes(action) && !modelSlug)) {
      setTemplate('');
      return;
    }
    const q = new URLSearchParams({ action, ...(modelSlug ? { model: modelSlug } : {}) });
    void fetch(`/api/v1/routes/default-template?${q.toString()}`)
      .then((r) => r.json() as Promise<{ data?: { template: string } }>)
      .then((j) => setTemplate(j.data?.template ?? ''))
      .catch(() => setTemplate(''));
  }, [action, modelSlug]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(draft.id ? `/api/v1/routes/${draft.id}` : '/api/v1/routes', {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toBody(draft)),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string; details?: Array<{ path: string; message: string }> } };
      if (!res.ok || !json.success) {
        const detail = json.error?.details?.[0];
        throw new Error(detail ? `${detail.path}: ${detail.message}` : (json.error?.message ?? 'Failed to save route.'));
      }
      setNotice(`Saved. ${draft.path} is live now.`);
      setDraft(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save route.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: SiteRoute) => {
    if (!window.confirm(`Delete route ${r.method} ${r.path}?`)) return;
    setError(null);
    const res = await fetch(`/api/v1/routes/${r.id}`, { method: 'DELETE' });
    if (res.ok) {
      setNotice(`Deleted ${r.path}.`);
      await load();
    } else setError('Unable to delete route.');
  };

  const model = models.find((m) => m.slug === draft?.model);
  const set = (patch: Partial<Draft>) => draft && setDraft({ ...draft, ...patch });
  const setRules = (patch: Partial<Rules>) => draft && setDraft({ ...draft, rules: { ...draft.rules, ...patch } });
  const toggle = (list: string[], name: string, on: boolean) => (on ? [...list, name] : list.filter((x) => x !== name));

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <RouteIcon className="w-6 h-6 text-blue-400" aria-hidden="true" /> Routes
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Add pages and APIs without code: pick a URL, what it shows, and who may see it. Changes are live as soon as you save.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDraft(toDraft(null))}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New Route
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}

      <div className="rounded-3xl glass p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading routes...</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-slate-400">No routes yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {items.map((r) => (
              <li key={r.id} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-mono text-sm text-slate-100 break-all">
                    <span className="text-slate-400">{r.method}</span> {r.path}
                  </p>
                  <p className="text-xs text-slate-400">
                    {ACTIONS.find((a) => a.value === r.action)?.label}
                    {r.model ? ` · ${r.model}` : ''}
                    {r.target ? ` · ${r.target}` : ''}
                    {r.rules.login || r.rules.loginRedirect ? ' · signed-in only' : ''}
                    {r.rules.roles.length ? ` · roles: ${r.rules.roles.join(', ')}` : ''}
                    {r.rules.memberFields.length ? ` · members see: ${r.rules.memberFields.join(', ')}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => setDraft(toDraft(r))} aria-label={`Edit route ${r.path}`} className="p-1.5 rounded text-slate-300 hover:bg-slate-800">
                    <Pencil className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <button type="button" onClick={() => void remove(r)} aria-label={`Delete route ${r.path}`} className="p-1.5 rounded text-red-400 hover:bg-red-500/10">
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {draft && (
        <form onSubmit={(e) => void save(e)} className="rounded-3xl glass p-6 space-y-5" aria-labelledby="route-form-title">
          <div className="flex items-center justify-between">
            <h2 id="route-form-title" className="text-base font-bold text-slate-100">
              {draft.id ? `Edit ${draft.path}` : 'New Route'}
            </h2>
            <button type="button" onClick={() => setDraft(null)} aria-label="Close route form" className="text-slate-400 hover:text-slate-100">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="route-action" className={labelCls}>What it does</label>
              <select id="route-action" value={draft.action} onChange={(e) => set({ action: e.target.value as Action })} className={inputCls}>
                {ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>{a.label}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="route-path" className={labelCls}>
                URL path <span className="text-slate-400 font-normal">({draft.action === 'create' ? 'GET shows the form, POST saves' : 'GET'})</span>
              </label>
              <input
                id="route-path"
                required
                value={draft.path}
                onChange={(e) => set({ path: e.target.value })}
                placeholder={draft.action === 'show' ? '/products/:slug' : draft.action === 'json' ? '/feeds/products' : '/shop'}
                aria-describedby="route-path-help"
                className={`${inputCls} font-mono`}
              />
              <p id="route-path-help" className="text-xs text-slate-400 mt-1">Use :name for a part of the URL that changes, e.g. /products/:slug.</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {USES_MODEL.includes(draft.action) && (
              <div>
                <label htmlFor="route-model" className={labelCls}>Model</label>
                <select id="route-model" required value={draft.model} onChange={(e) => set({ model: e.target.value, fields: [], sort: '', rules: { ...draft.rules, memberFields: [] } })} className={inputCls}>
                  <option value="">Choose…</option>
                  {models.map((m) => (
                    <option key={m.slug} value={m.slug}>{m.label}</option>
                  ))}
                </select>
              </div>
            )}
            {['page', 'redirect', 'create'].includes(draft.action) && (
              <div className={draft.action === 'redirect' ? '' : 'sm:col-span-2'}>
                <label htmlFor="route-target" className={labelCls}>
                  {draft.action === 'page' ? 'Page or post slug' : draft.action === 'redirect' ? 'Redirect to' : 'After saving, go to (optional)'}
                </label>
                <input
                  id="route-target"
                  required={draft.action !== 'create'}
                  value={draft.target}
                  onChange={(e) => set({ target: e.target.value })}
                  placeholder={draft.action === 'page' ? 'about' : '/thank-you or https://…'}
                  className={`${inputCls} font-mono`}
                />
              </div>
            )}
            {draft.action === 'redirect' && (
              <div>
                <label htmlFor="route-status" className={labelCls}>Status code</label>
                <select id="route-status" value={draft.status} onChange={(e) => set({ status: Number(e.target.value) === 301 ? 301 : 302 })} className={inputCls}>
                  <option value={302}>302 — Temporary</option>
                  <option value={301}>301 — Permanent</option>
                </select>
              </div>
            )}
            {(draft.action === 'list' || draft.action === 'json') && model && (
              <>
                <div>
                  <label htmlFor="route-sort" className={labelCls}>Sort by</label>
                  <select id="route-sort" value={draft.sort} onChange={(e) => set({ sort: e.target.value })} className={inputCls}>
                    <option value="">Newest first</option>
                    {model.fields
                      .filter((f) => !['richtext', 'json', 'manyToMany'].includes(f.type))
                      .flatMap((f) => [
                        <option key={f.name} value={f.name}>{f.label} (A→Z, low→high)</option>,
                        <option key={`-${f.name}`} value={`-${f.name}`}>{f.label} (Z→A, high→low)</option>,
                      ])}
                  </select>
                </div>
                <div>
                  <label htmlFor="route-page-size" className={labelCls}>Per page</label>
                  <input id="route-page-size" type="number" min={1} max={100} value={draft.pageSize} onChange={(e) => set({ pageSize: e.target.value })} placeholder="20" className={inputCls} />
                </div>
              </>
            )}
          </div>

          {draft.action !== 'redirect' && draft.action !== 'json' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="route-title" className={labelCls}>Page title (optional)</label>
                <input id="route-title" value={draft.title} onChange={(e) => set({ title: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label htmlFor="route-view" className={labelCls}>Template</label>
                <select id="route-view" value={draft.view} onChange={(e) => set({ view: e.target.value })} className={inputCls}>
                  <option value="">Generated from the fields</option>
                  {views.map((v) => (
                    <option key={v} value={v}>views/{v}.html</option>
                  ))}
                </select>
              </div>
              {template && !draft.view && (
                <details className="sm:col-span-3 text-sm text-slate-300">
                  <summary className="cursor-pointer">Show the generated template{draft.action === 'list' ? ' (used for each record)' : ''}</summary>
                  <p className="text-xs text-slate-400 mt-2">
                    Copy it to views/&lt;name&gt;.html in the site folder to customise. {'{{field}}'} is escaped; {'{{{field}}}'} is only allowed for rich text.
                  </p>
                  <pre className="mt-2 p-3 rounded bg-slate-950 border border-slate-700 text-xs overflow-x-auto">{template}</pre>
                </details>
              )}
            </div>
          )}

          {draft.action === 'create' && model && (
            <fieldset>
              <legend className="text-sm font-semibold text-slate-100 mb-2">Fields visitors may fill (none ticked = all)</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {model.fields.map((f) => (
                  <label key={f.name} className="flex items-center gap-1.5 text-sm text-slate-200">
                    <input type="checkbox" checked={draft.fields.includes(f.name)} onChange={(e) => set({ fields: toggle(draft.fields, f.name, e.target.checked) })} />
                    {f.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <fieldset className="space-y-4 border-t border-slate-800 pt-4">
            <legend className="text-sm font-semibold text-slate-100">Rules</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <label className="flex items-center gap-2 text-sm text-slate-200">
                <input type="checkbox" checked={draft.rules.login} onChange={(e) => setRules({ login: e.target.checked })} />
                Signed-in users only
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-200">
                <input type="checkbox" checked={draft.rules.loginRedirect} onChange={(e) => setRules({ loginRedirect: e.target.checked })} />
                Send visitors who are not signed in to the login page
              </label>
            </div>
            {model && USES_MODEL.includes(draft.action) && draft.action !== 'create' && (
              <fieldset>
                <legend className="text-sm text-slate-200 mb-1">Members-only fields (hidden from visitors who are not signed in)</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {model.fields.map((f) => (
                    <label key={f.name} className="flex items-center gap-1.5 text-sm text-slate-200">
                      <input
                        type="checkbox"
                        checked={draft.rules.memberFields.includes(f.name)}
                        onChange={(e) => setRules({ memberFields: toggle(draft.rules.memberFields, f.name, e.target.checked) })}
                      />
                      {f.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="route-roles" className={labelCls}>Only these roles</label>
                <input id="route-roles" value={draft.roles} onChange={(e) => set({ roles: e.target.value })} placeholder="editor, author" aria-describedby="route-roles-help" className={inputCls} />
                <p id="route-roles-help" className="text-xs text-slate-400 mt-1">Comma-separated. Available: {roles.join(', ')}</p>
              </div>
              <div>
                <label htmlFor="route-rate" className={labelCls}>Requests per minute per visitor</label>
                <input id="route-rate" type="number" min={0} value={draft.rules.rateLimit} onChange={(e) => setRules({ rateLimit: Number(e.target.value) || 0 })} aria-describedby="route-zero-help" className={inputCls} />
              </div>
              <div>
                <label htmlFor="route-cache" className={labelCls}>Cache for (seconds)</label>
                <input id="route-cache" type="number" min={0} value={draft.rules.cacheTtl} onChange={(e) => setRules({ cacheTtl: Number(e.target.value) || 0 })} aria-describedby="route-zero-help" className={inputCls} />
              </div>
            </div>
            <p id="route-zero-help" className="text-xs text-slate-400">0 = off. Pages that depend on who is signed in are never cached publicly.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {draft.action === 'json' && (
                <div>
                  <label htmlFor="route-cors" className={labelCls}>Other sites that may read this API (one origin per line)</label>
                  <textarea id="route-cors" rows={3} value={draft.cors} onChange={(e) => set({ cors: e.target.value })} placeholder="https://partner.example" className={`${inputCls} font-mono`} />
                </div>
              )}
              <div>
                <label htmlFor="route-headers" className={labelCls}>Extra response headers (Name: value, one per line)</label>
                <textarea id="route-headers" rows={3} value={draft.headers} onChange={(e) => set({ headers: e.target.value })} placeholder="X-Robots-Tag: noindex" className={`${inputCls} font-mono`} />
              </div>
            </div>
          </fieldset>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDraft(null)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
              style={brandStyle(settings.adminColor)}
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              Save Route
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
