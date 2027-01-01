import { NumberInput } from '../components/NumberInput';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { confirmDialog } from '../components/Dialog';
import { Code2, Loader2, Pencil, Plus, Route as RouteIcon, Trash2, X } from 'lucide-react';
import { brandStyle, failureMessage, plainErrorMessage, showOpenedForm } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { useDraftGuard } from '../editor/unsaved-guard';

type Action = 'show' | 'list' | 'page' | 'redirect' | 'create' | 'json' | 'update' | 'delete' | 'plugin';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RedirectIf {
  when: 'signedIn' | 'signedOut' | 'role' | 'query';
  roles?: string[];
  param?: string;
  value?: string;
  to: string;
}

interface Rules {
  login: boolean;
  loginRedirect: boolean;
  roles: string[];
  memberFields: string[];
  rateLimit: number;
  cacheTtl: number;
  cors: string[];
  headers: Array<{ name: string; value: string }>;
  redirectIf: RedirectIf[];
}

interface SiteRoute {
  id: string;
  method: Method;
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
  method: Method;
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
  { value: 'update', label: 'Update a record (JSON, PUT/PATCH)' },
  { value: 'delete', label: 'Delete a record (JSON, DELETE)' },
  { value: 'plugin', label: 'Plugin action' },
];
const USES_MODEL: Action[] = ['show', 'list', 'create', 'json', 'update', 'delete'];
const EMPTY_RULES: Rules = { login: false, loginRedirect: false, roles: [], memberFields: [], rateLimit: 0, cacheTtl: 0, cors: [], headers: [], redirectIf: [] };
/** Methods each action may use; the first is the default. */
const METHODS: Record<Action, Method[]> = {
  show: ['GET'],
  list: ['GET'],
  page: ['GET'],
  redirect: ['GET'],
  json: ['GET'],
  create: ['POST'],
  update: ['PATCH', 'PUT'],
  delete: ['DELETE'],
  plugin: ['GET', 'POST'],
};
const WHEN_LABELS: Record<RedirectIf['when'], string> = {
  signedIn: 'Visitor is signed in',
  signedOut: 'Visitor is not signed in',
  role: 'Role is one of',
  query: 'Query parameter equals',
};
const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const labelCls = 'block text-sm font-medium text-slate-200 mb-1';

function toDraft(r: SiteRoute | null): Draft {
  const rules = { ...EMPTY_RULES, ...r?.rules };
  return {
    id: r?.id ?? null,
    method: r?.method ?? 'GET',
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
    method: METHODS[d.action].includes(d.method) ? d.method : METHODS[d.action][0],
    path: d.path.trim(),
    action: d.action,
    ...(usesModel && d.model ? { model: d.model } : {}),
    ...(['page', 'redirect', 'create', 'plugin'].includes(d.action) && d.target.trim() ? { target: d.target.trim() } : {}),
    ...(d.action === 'redirect' ? { status: d.status } : {}),
    ...(d.view && ['show', 'list', 'page', 'create'].includes(d.action) ? { view: d.view } : {}),
    ...(d.title.trim() ? { title: d.title.trim() } : {}),
    ...((d.action === 'list' || d.action === 'json') && d.pageSize ? { pageSize: Number(d.pageSize) } : {}),
    ...((d.action === 'list' || d.action === 'json') && d.sort ? { sort: d.sort } : {}),
    ...((d.action === 'create' || d.action === 'update') && d.fields.length ? { fields: d.fields } : {}),
    rules: {
      ...d.rules,
      memberFields: usesModel ? d.rules.memberFields : [],
      redirectIf: d.rules.redirectIf.map((c) => ({
        when: c.when,
        to: c.to.trim(),
        ...(c.when === 'role' ? { roles: c.roles ?? [] } : {}),
        ...(c.when === 'query' ? { param: c.param ?? '', value: c.value ?? '' } : {}),
      })),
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
  const [pluginActions, setPluginActions] = useState<Array<{ id: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const openDraft = useDraftGuard(draft, (next) => { setError(null); setDraft(next); });
  const [template, setTemplate] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/v1/routes');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: SiteRoute[]; views: string[]; models: ModelInfo[]; roles: string[]; pluginActions: Array<{ id: string }> };
        error?: { message: string };
      };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Failed to load routes.');
      setItems(json.data.items);
      setViews(json.data.views);
      setModels(json.data.models);
      setRoles(json.data.roles);
      setPluginActions(json.data.pluginActions);
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load routes.'));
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
    if (!action || ['redirect', 'json', 'update', 'delete', 'plugin'].includes(action) || (USES_MODEL.includes(action) && !modelSlug)) {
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
      setError(plainErrorMessage(err, 'Unable to save route.'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: SiteRoute) => {
    if (!(await confirmDialog({ title: `Delete the route ${r.method} ${r.path}?`, message: 'The page or API at this address stops working at once.', confirmText: 'Delete route', danger: true }))) return;
    setError(null);
    const res = await fetch(`/api/v1/routes/${r.id}`, { method: 'DELETE' });
    if (res.ok) {
      setNotice(`Deleted ${r.path}.`);
      await load();
    } else setError(await failureMessage(res, 'Unable to delete route.'));
  };

  const model = models.find((m) => m.slug === draft?.model);
  const set = (patch: Partial<Draft>) => draft && setDraft({ ...draft, ...patch });
  const setRules = (patch: Partial<Rules>) => draft && setDraft({ ...draft, rules: { ...draft.rules, ...patch } });
  const toggle = (list: string[], name: string, on: boolean) => (on ? [...list, name] : list.filter((x) => x !== name));

  // A failed save is told next to the Save button; the form can be far below the top of the page.
  const errorBox = error && (
    <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
      {error}
    </div>
  );

  return (
    <div className="space-y-6">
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
          onClick={() => void openDraft(toDraft(null))}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New Route
        </button>
      </div>

      {!draft && errorBox}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}

      <div className="rounded-3xl glass p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading routes...</p>
        ) : loadError && items.length === 0 ? (
          <LoadErrorState what="routes" detail={loadError} onRetry={() => void load()} />
        ) : items.length === 0 ? (
          <EmptyState title="No routes yet." purpose="A route serves a custom address on your site with a page of your choice." />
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
                  <a
                    href={`/api/v1/routes/${r.id}/plugin.zip`}
                    download
                    aria-label={`Download a custom-code plugin for ${r.path}`}
                    title="Custom code: download a plugin skeleton for this route"
                    className="p-1.5 rounded text-slate-300 hover:bg-slate-800"
                  >
                    <Code2 className="w-4 h-4" aria-hidden="true" />
                  </a>
                  <button type="button" onClick={() => void openDraft(toDraft(r))} aria-label={`Edit route ${r.path}`} className="p-1.5 rounded text-slate-300 hover:bg-slate-800">
                    <Pencil className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <BusyButton type="button" onClick={() => remove(r)} aria-label={`Delete route ${r.path}`} className="p-1.5 rounded text-red-400 hover:bg-red-500/10">
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </BusyButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {draft && (
        <form key={draft.id ?? 'new'} ref={showOpenedForm} onSubmit={(e) => void save(e)} className="scroll-mt-24 rounded-3xl glass p-6 space-y-5" aria-labelledby="route-form-title">
          <div className="flex items-center justify-between">
            <h2 id="route-form-title" className="text-base font-bold text-slate-100">
              {draft.id ? `Edit ${draft.path}` : 'New Route'}
            </h2>
            <button type="button" onClick={() => void openDraft(null)} aria-label="Close route form" className="text-slate-400 hover:text-slate-100">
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
                URL path <span className="text-slate-400 font-normal">({draft.action === 'create' ? 'GET shows the form, POST saves' : METHODS[draft.action].length > 1 ? 'method below' : METHODS[draft.action][0]})</span>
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
            {METHODS[draft.action].length > 1 && (
              <div>
                <label htmlFor="route-method" className={labelCls}>Method</label>
                <select id="route-method" value={METHODS[draft.action].includes(draft.method) ? draft.method : METHODS[draft.action][0]} onChange={(e) => set({ method: e.target.value as Method })} className={inputCls}>
                  {METHODS[draft.action].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
            )}
            {draft.action === 'plugin' && (
              <div className="sm:col-span-2">
                <label htmlFor="route-plugin-action" className={labelCls}>Plugin action</label>
                <select id="route-plugin-action" required value={draft.target} onChange={(e) => set({ target: e.target.value })} aria-describedby="route-plugin-help" className={inputCls}>
                  <option value="">Choose…</option>
                  {pluginActions.map((a) => (
                    <option key={a.id} value={a.id}>{a.id}</option>
                  ))}
                </select>
                <p id="route-plugin-help" className="text-xs text-slate-400 mt-1">
                  Actions of active plugins with the approved routes:action permission. To write one, save the route and use its custom-code button.
                </p>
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

          {['show', 'list', 'page', 'create', 'plugin'].includes(draft.action) && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="route-title" className={labelCls}>Page title (optional)</label>
                <input id="route-title" value={draft.title} onChange={(e) => set({ title: e.target.value })} className={inputCls} />
              </div>
              {draft.action !== 'plugin' && (
              <div>
                <label htmlFor="route-view" className={labelCls}>Template</label>
                <select id="route-view" value={draft.view} onChange={(e) => set({ view: e.target.value })} className={inputCls}>
                  <option value="">Generated from the fields</option>
                  {views.map((v) => (
                    <option key={v} value={v}>views/{v}.html</option>
                  ))}
                </select>
              </div>
              )}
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

          {(draft.action === 'create' || draft.action === 'update') && model && (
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
            {model && ['show', 'list', 'json', 'update'].includes(draft.action) && (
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
                <NumberInput id="route-rate" min={0} value={draft.rules.rateLimit} onChange={(n) => setRules({ rateLimit: n })} aria-describedby="route-zero-help" className={inputCls} />
              </div>
              <div>
                <label htmlFor="route-cache" className={labelCls}>Cache for (seconds)</label>
                <NumberInput id="route-cache" min={0} value={draft.rules.cacheTtl} onChange={(n) => setRules({ cacheTtl: n })} aria-describedby="route-zero-help" className={inputCls} />
              </div>
            </div>
            <p id="route-zero-help" className="text-xs text-slate-400">0 = off. Pages that depend on who is signed in are never cached publicly.</p>
            <fieldset>
              <legend className="text-sm text-slate-200 mb-1">Redirect if (checked in order, before everything else)</legend>
              <div className="space-y-2">
                {draft.rules.redirectIf.map((c, i) => {
                  const setC = (patch: Partial<RedirectIf>) => setRules({ redirectIf: draft.rules.redirectIf.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                  return (
                    <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_1fr_auto] gap-2 items-end">
                      <div>
                        <label htmlFor={`rif-when-${i}`} className="block text-xs text-slate-300 mb-1">When</label>
                        <select id={`rif-when-${i}`} value={c.when} onChange={(e) => setC({ when: e.target.value as RedirectIf['when'] })} className={inputCls}>
                          {Object.entries(WHEN_LABELS).map(([v, l]) => (
                            <option key={v} value={v}>{l}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        {c.when === 'role' && (
                          <>
                            <label htmlFor={`rif-roles-${i}`} className="block text-xs text-slate-300 mb-1">Roles (comma-separated)</label>
                            <input id={`rif-roles-${i}`} value={(c.roles ?? []).join(', ')} onChange={(e) => setC({ roles: lines(e.target.value) })} className={inputCls} />
                          </>
                        )}
                        {c.when === 'query' && (
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor={`rif-param-${i}`} className="block text-xs text-slate-300 mb-1">Parameter</label>
                              <input id={`rif-param-${i}`} value={c.param ?? ''} onChange={(e) => setC({ param: e.target.value })} className={`${inputCls} font-mono`} />
                            </div>
                            <div>
                              <label htmlFor={`rif-value-${i}`} className="block text-xs text-slate-300 mb-1">Equals</label>
                              <input id={`rif-value-${i}`} value={c.value ?? ''} onChange={(e) => setC({ value: e.target.value })} className={`${inputCls} font-mono`} />
                            </div>
                          </div>
                        )}
                      </div>
                      <div>
                        <label htmlFor={`rif-to-${i}`} className="block text-xs text-slate-300 mb-1">Go to</label>
                        <input id={`rif-to-${i}`} required value={c.to} onChange={(e) => setC({ to: e.target.value })} placeholder="/login" className={`${inputCls} font-mono`} />
                      </div>
                      <button
                        type="button"
                        onClick={() => setRules({ redirectIf: draft.rules.redirectIf.filter((_, j) => j !== i) })}
                        aria-label={`Remove redirect condition ${i + 1}`}
                        className="p-2 rounded text-red-400 hover:bg-red-500/10"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setRules({ redirectIf: [...draft.rules.redirectIf, { when: 'signedOut', to: '/login' }] })}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-sm text-slate-200 hover:bg-slate-800"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" /> Add condition
                </button>
              </div>
            </fieldset>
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

          {errorBox}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => void openDraft(null)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">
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
