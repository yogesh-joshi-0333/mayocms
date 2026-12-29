/**
 * Renders a plugin's declarative admin page (plugin.json "admin.pages"). No plugin code runs here:
 * the page is a list of Mayo components whose data comes from the plugin's own REST routes
 * (`rest:/path` → `/api/v1/<slug>/path`); those routes check their own `auth` on the server.
 * Everything is rendered as text (no HTML from the plugin).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Download, Info, Loader2, XCircle } from 'lucide-react';
import { alertDialog, confirmDialog } from '../components/Dialog';
import { brandStyle } from '../ui';
import type { SiteBrandingSettings } from '../types';

type RestPath = string;
interface Column { key: string; label: string }
interface RowAction { label: string; method: string; path: RestPath; confirm?: string; tone?: 'default' | 'danger' }
interface FieldDef { key: string; label: string; type: string; options?: string[]; required?: boolean; help?: string }

export type PluginLeafComponent =
  | { type: 'markdown'; text: string }
  | { type: 'notice'; tone: 'info' | 'success' | 'warning' | 'error'; text: string }
  | { type: 'stats'; title?: string; source: RestPath }
  | { type: 'table'; title?: string; source: RestPath; columns: Array<string | Column>; rowKey: string; rowActions: RowAction[]; emptyText?: string; search?: boolean; pageSize?: number }
  | { type: 'form'; title?: string; source?: RestPath; fields: FieldDef[]; submit: { label: string; method: string; path: RestPath } }
  | { type: 'download'; title?: string; label: string; path: RestPath; help?: string }
  | { type: 'chart'; title?: string; source: RestPath; kind: 'bar' | 'line'; labelKey?: string; valueKey?: string }
  | { type: 'detail'; title?: string; source: RestPath; fields?: Column[]; actions?: RowAction[] };

export type PluginComponent =
  | PluginLeafComponent
  | { type: 'tabs'; tabs: Array<{ id: string; label: string; components: PluginLeafComponent[] }> };

export interface PluginPage {
  slug: string;
  id: string;
  title: string;
  components: PluginComponent[];
}

/** `rest:/orders/:id` → `/api/v1/<slug>/orders/<id>`. */
export function pluginApiUrl(slug: string, path: RestPath, id?: string): string {
  let p = path.replace(/^rest:/, '');
  if (p.includes(':id')) p = p.replace(/:id/g, encodeURIComponent(id ?? ''));
  return `/api/v1/${encodeURIComponent(slug)}${p === '/' ? '' : p}`;
}

export function buildTableUrl(
  slug: string,
  source: RestPath,
  query?: { page?: number; limit?: number; search?: string }
): string {
  const base = pluginApiUrl(slug, source);
  const params = new URLSearchParams();
  if (query?.page !== undefined && Number.isInteger(query.page) && query.page >= 1) {
    params.set('page', String(query.page));
  }
  if (query?.limit !== undefined && Number.isInteger(query.limit) && query.limit >= 1) {
    params.set('limit', String(query.limit));
  }
  const q = query?.search?.trim();
  if (q) params.set('search', q);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function normalizeTableResponse(data: unknown): { items: Array<Record<string, unknown>>; total: number | null } {
  if (Array.isArray(data)) return { items: asList(data), total: null };
  if (data && typeof data === 'object') {
    const rawTotal = (data as { total?: unknown }).total;
    const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0 ? Math.floor(rawTotal) : null;
    return { items: asList(data), total };
  }
  return { items: [], total: null };
}

async function callPlugin(url: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Empty or non-JSON body.
  }
  if (!res.ok) {
    const err = (json as { error?: unknown } | null)?.error;
    const msg = typeof err === 'string' ? err : (err as { message?: string } | undefined)?.message;
    throw new Error(msg ?? `Request failed (HTTP ${res.status}).`);
  }
  return json;
}

/** What a plugin route says after a form: its own `message`, or "Saved.". */
export const savedText = (answer: unknown): string => {
  const message = (answer as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message.trim().slice(0, 300) : 'Saved.';
};

const asList = (data: unknown): Array<Record<string, unknown>> => {
  const list = Array.isArray(data) ? data : (data as { items?: unknown } | null)?.items;
  return Array.isArray(list) ? list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : [];
};

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

const readKey = (row: Record<string, unknown>, key: string): unknown =>
  key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), row);

/** Small safe Markdown subset: headings, lists, paragraphs, **bold**, `code`, [links](https://…). */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={m.index}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={m.index} className="px-1 rounded bg-slate-800 text-sm">{m[2]}</code>);
    else if (m[3] && m[4]) {
      out.push(
        /^https?:\/\//i.test(m[4]) || /^\/(?!\/)/.test(m[4]) ? (
          <a key={m.index} href={m[4]} target="_blank" rel="noreferrer noopener" className="underline">{m[3]}</a>
        ) : (
          m[3]
        )
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Markdown({ text }: { text: string }) {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/);
  return (
    <div className="space-y-3 text-sm text-slate-300">
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        const h = /^(#{1,3})\s+(.*)$/.exec(lines[0] ?? '');
        if (h && lines.length === 1) {
          const cls = h[1]!.length === 1 ? 'text-lg' : 'text-base';
          return <h2 key={i} className={`${cls} font-bold text-slate-100`}>{inline(h[2]!)}</h2>;
        }
        if (lines.every((l) => /^[-*]\s+/.test(l))) {
          return (
            <ul key={i} className="list-disc pl-5 space-y-1">
              {lines.map((l, j) => <li key={j}>{inline(l.replace(/^[-*]\s+/, ''))}</li>)}
            </ul>
          );
        }
        return <p key={i}>{inline(lines.join(' '))}</p>;
      })}
    </div>
  );
}

const NOTICE = {
  info: { cls: 'border-sky-500/40 bg-sky-500/10 text-sky-200', Icon: Info },
  success: { cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200', Icon: CheckCircle2 },
  warning: { cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200', Icon: AlertTriangle },
  error: { cls: 'border-red-500/40 bg-red-500/10 text-red-200', Icon: XCircle },
} as const;

function Notice({ tone, text }: { tone: keyof typeof NOTICE; text: string }) {
  const { cls, Icon } = NOTICE[tone] ?? NOTICE.info;
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex gap-2 items-start p-3.5 rounded border text-sm ${cls}`}>
      <Icon className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

function useSource(url: string | null, reloadKey: number) {
  const [state, setState] = useState<{ loading: boolean; data: unknown; error: string | null }>({ loading: !!url, data: null, error: null });
  const reqSeq = useRef(0);
  useEffect(() => {
    if (!url) return;
    const seq = ++reqSeq.current;
    const ac = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    callPlugin(url, 'GET', undefined, ac.signal)
      .then((data) => {
        if (seq === reqSeq.current) setState({ loading: false, data, error: null });
      })
      .catch((err: unknown) => {
        if (seq !== reqSeq.current || ac.signal.aborted) return;
        setState({ loading: false, data: null, error: err instanceof Error ? err.message : 'Failed to load.' });
      });
    return () => {
      ac.abort();
    };
  }, [url, reloadKey]);
  return state;
}

const Card = ({ title, children }: { title?: string; children: ReactNode }) => (
  <section className="rounded-3xl glass p-6 space-y-4">
    {title && <h2 className="text-base font-bold text-slate-100">{title}</h2>}
    {children}
  </section>
);

const Loading = () => (
  <div className="flex items-center gap-2 text-sm text-slate-400">
    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading…
  </div>
);

function Stats({ slug, c, reloadKey }: { slug: string; c: Extract<PluginComponent, { type: 'stats' }>; reloadKey: number }) {
  const { loading, data, error } = useSource(pluginApiUrl(slug, c.source), reloadKey);
  const tiles = asList(data);
  return (
    <Card title={c.title}>
      {loading ? <Loading /> : error ? <Notice tone="error" text={error} /> : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {tiles.map((t, i) => (
            <div key={i} className="min-w-0 rounded-2xl bg-white/5 p-4">
              <p className="text-sm text-slate-400">{cellText(t.label)}</p>
              <p className="text-2xl font-bold text-slate-100 mt-1 break-words">{cellText(t.value)}</p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Table({ slug, c, reloadKey, onChanged, settings }: {
  slug: string; c: Extract<PluginComponent, { type: 'table' }>; reloadKey: number; onChanged: () => void; settings: SiteBrandingSettings;
}) {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const limit = c.pageSize ?? 20;
  const useQuery = Boolean(c.search || c.pageSize !== undefined || page > 1 || debouncedSearch !== '');
  const tableUrl = useQuery
    ? buildTableUrl(slug, c.source, { page, limit, search: debouncedSearch })
    : pluginApiUrl(slug, c.source);

  const { loading, data, error } = useSource(tableUrl, reloadKey);
  const [busy, setBusy] = useState<string | null>(null);
  const columns: Column[] = c.columns.map((col) => (typeof col === 'string' ? { key: col, label: col.replace(/[_.]/g, ' ') } : col));
  const { items: rows, total } = normalizeTableResponse(data);
  const totalPages = total !== null ? Math.max(1, Math.ceil(total / limit)) : 1;

  const run = async (action: RowAction, row: Record<string, unknown>) => {
    const id = cellText(readKey(row, c.rowKey));
    if (action.confirm && !(await confirmDialog({ title: action.label, message: action.confirm, confirmText: action.label, danger: action.tone === 'danger' }))) return;
    setBusy(`${action.label}:${id}`);
    try {
      await callPlugin(pluginApiUrl(slug, action.path, id), action.method.toUpperCase(), action.method === 'delete' ? undefined : { id });
      onChanged();
    } catch (err) {
      await alertDialog({ title: `${action.label} failed`, message: err instanceof Error ? err.message : 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title={c.title}>
      {c.search && (
        <div className="flex justify-end">
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search…"
            aria-label={c.title ? `Search ${c.title}` : 'Search table'}
            className="w-full sm:w-64 px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
        </div>
      )}
      {loading ? <Loading /> : error ? <Notice tone="error" text={error} /> : rows.length === 0 ? (
        <p className="text-sm text-slate-400">{c.emptyText ?? 'Nothing here yet.'}</p>
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-slate-400 border-b border-white/10">
                <tr>
                  {columns.map((col) => <th key={col.key} scope="col" className="py-2 pr-4 font-medium capitalize">{col.label}</th>)}
                  {c.rowActions.length > 0 && <th scope="col" className="py-2"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={cellText(readKey(row, c.rowKey)) || i} className="border-b border-white/5 text-slate-200">
                    {columns.map((col) => <td key={col.key} className="py-2 pr-4 align-top">{cellText(readKey(row, col.key))}</td>)}
                    {c.rowActions.length > 0 && (
                      <td className="py-2 text-right whitespace-nowrap space-x-2">
                        {c.rowActions.map((a) => {
                          const key = `${a.label}:${cellText(readKey(row, c.rowKey))}`;
                          return (
                            <button
                              key={a.label}
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void run(a, row)}
                              className={`px-2.5 py-1 rounded text-xs font-semibold disabled:opacity-50 ${a.tone === 'danger' ? 'bg-red-600 text-white' : ''}`}
                              style={a.tone === 'danger' ? undefined : brandStyle(settings.adminColor)}
                            >
                              {busy === key ? <Loader2 className="w-3 h-3 animate-spin inline" aria-label="Working" /> : a.label}
                            </button>
                          );
                        })}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {total !== null && (
            <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
              <span>Page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded border border-white/10 text-slate-200 disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 rounded border border-white/10 text-slate-200 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function Form({ slug, c, reloadKey, onChanged, settings, formId }: {
  slug: string; c: Extract<PluginComponent, { type: 'form' }>; reloadKey: number; onChanged: () => void; settings: SiteBrandingSettings; formId: string;
}) {
  const source = useSource(c.source ? pluginApiUrl(slug, c.source) : null, reloadKey);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const start = source.data && typeof source.data === 'object' && !Array.isArray(source.data) ? (source.data as Record<string, unknown>) : {};
    setValues(Object.fromEntries(c.fields.map((f) => [f.key, start[f.key] ?? (f.type === 'boolean' ? false : '')])));
  }, [source.data, c.fields]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setResult(null);
    const body = Object.fromEntries(
      c.fields.map((f) => {
        const v = values[f.key];
        if (f.type === 'number') return [f.key, v === '' || v === undefined ? null : Number(v)];
        if (f.type === 'boolean') return [f.key, v === true];
        return [f.key, v === undefined || v === null ? '' : String(v)];
      })
    );
    try {
      const answer = await callPlugin(pluginApiUrl(slug, c.submit.path), c.submit.method.toUpperCase(), body);
      setResult({ tone: 'success', text: savedText(answer) });
      // A "create" form (no source) starts empty again; an edit form reloads from its source.
      if (!c.source) setValues(Object.fromEntries(c.fields.map((f) => [f.key, f.type === 'boolean' ? false : ''])));
      onChanged();
    } catch (err) {
      setResult({ tone: 'error', text: err instanceof Error ? err.message : 'Could not save.' });
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
  return (
    <Card title={c.title}>
      {source.loading ? <Loading /> : source.error ? <Notice tone="error" text={source.error} /> : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          {c.fields.map((f) => {
            const id = `${formId}-${f.key}`;
            const v = values[f.key];
            const set = (nv: unknown) => setValues((s) => ({ ...s, [f.key]: nv }));
            return (
              <div key={f.key}>
                {f.type === 'boolean' ? (
                  <label htmlFor={id} className="flex items-center gap-2 text-sm text-slate-200">
                    <input id={id} type="checkbox" checked={v === true} onChange={(e) => set(e.target.checked)} />
                    {f.label}
                  </label>
                ) : (
                  <>
                    <label htmlFor={id} className="block text-sm font-medium text-slate-200 mb-1">
                      {f.label}{f.required && <span aria-hidden="true"> *</span>}
                    </label>
                    {f.type === 'textarea' ? (
                      <textarea id={id} rows={4} required={f.required} value={cellText(v)} onChange={(e) => set(e.target.value)} className={inputCls} />
                    ) : f.type === 'select' ? (
                      <select id={id} required={f.required} value={cellText(v)} onChange={(e) => set(e.target.value)} className={inputCls}>
                        {!f.required && <option value="">—</option>}
                        {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input id={id} type={f.type} required={f.required} value={cellText(v)} onChange={(e) => set(e.target.value)} className={inputCls} />
                    )}
                  </>
                )}
                {f.help && <p className="text-xs text-slate-400 mt-1">{f.help}</p>}
              </div>
            );
          })}
          {result && <Notice tone={result.tone} text={result.text} />}
          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold disabled:opacity-50" style={brandStyle(settings.adminColor)}>
              {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {c.submit.label}
            </button>
          </div>
        </form>
      )}
    </Card>
  );
}

const MAX_CHART_POINTS = 200;

function Chart({ slug, c, reloadKey, settings }: {
  slug: string; c: Extract<PluginComponent, { type: 'chart' }>; reloadKey: number; settings: SiteBrandingSettings;
}) {
  const { loading, data, error } = useSource(pluginApiUrl(slug, c.source), reloadKey);
  const labelKey = c.labelKey ?? 'label';
  const valueKey = c.valueKey ?? 'value';
  const rawRows = asList(data);

  const parsed: Array<{ label: string; value: number }> = [];
  for (const row of rawRows) {
    const rawVal = readKey(row, valueKey);
    const num = typeof rawVal === 'number' ? rawVal : typeof rawVal === 'string' && rawVal.trim() !== '' ? Number(rawVal) : NaN;
    if (!Number.isFinite(num)) continue;
    parsed.push({ label: cellText(readKey(row, labelKey)), value: num });
  }

  const truncated = parsed.length > MAX_CHART_POINTS;
  const points = truncated ? parsed.slice(0, MAX_CHART_POINTS) : parsed;

  const width = 640;
  const height = 240;
  const padLeft = 48;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const minVal = points.length > 0 ? Math.min(0, ...points.map((p) => p.value)) : 0;
  const maxRaw = points.length > 0 ? Math.max(0, ...points.map((p) => p.value)) : 1;
  const maxVal = maxRaw === minVal ? minVal + 1 : maxRaw;
  const yOf = (v: number) => padTop + plotH - ((v - minVal) / (maxVal - minVal)) * plotH;
  const zeroY = yOf(0);
  const accent = settings.adminColor || '#6366f1';
  const summary = points.map((p) => `${p.label}: ${p.value}`).join(', ');
  const labelStep = Math.max(1, Math.ceil(points.length / 8));

  return (
    <Card title={c.title}>
      {loading ? <Loading /> : error ? <Notice tone="error" text={error} /> : points.length === 0 ? (
        <p className="text-sm text-slate-400">No data yet.</p>
      ) : (
        <div className="space-y-2">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${c.title ?? 'Chart'}: ${summary}`}
            className="w-full h-auto overflow-visible"
          >
            <title>{c.title ? `${c.title} — ${summary}` : summary}</title>
            <line x1={padLeft} y1={zeroY} x2={width - padRight} y2={zeroY} stroke="currentColor" className="text-slate-600" strokeWidth={1} />
            <text x={padLeft - 6} y={padTop + 4} textAnchor="end" fontSize={10} fill="currentColor" className="text-slate-400">{maxVal}</text>
            {minVal < 0 && (
              <text x={padLeft - 6} y={padTop + plotH} textAnchor="end" fontSize={10} fill="currentColor" className="text-slate-400">{minVal}</text>
            )}
            {minVal < 0 && maxVal > 0 && (
              <text x={padLeft - 6} y={zeroY + 3} textAnchor="end" fontSize={10} fill="currentColor" className="text-slate-400">0</text>
            )}

            {c.kind === 'bar' ? (
              points.map((p, i) => {
                const slotW = plotW / points.length;
                const barW = Math.max(2, slotW * 0.65);
                const x = padLeft + i * slotW + (slotW - barW) / 2;
                const valY = yOf(p.value);
                const barY = p.value >= 0 ? valY : zeroY;
                const barH = Math.max(1, Math.abs(zeroY - valY));
                return (
                  <g key={i}>
                    <title>{`${p.label}: ${p.value}`}</title>
                    <rect x={x} y={barY} width={barW} height={barH} rx={2} fill={accent} />
                    {i % labelStep === 0 && (
                      <text x={x + barW / 2} y={height - 10} textAnchor="middle" fontSize={10} fill="currentColor" className="text-slate-400">
                        {p.label.slice(0, 12)}
                      </text>
                    )}
                  </g>
                );
              })
            ) : (
              <>
                <polyline
                  fill="none"
                  stroke={accent}
                  strokeWidth={2}
                  points={points
                    .map((p, i) => {
                      const x = points.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (points.length - 1)) * plotW;
                      return `${x},${yOf(p.value)}`;
                    })
                    .join(' ')}
                />
                {points.map((p, i) => {
                  const x = points.length === 1 ? padLeft + plotW / 2 : padLeft + (i / (points.length - 1)) * plotW;
                  const y = yOf(p.value);
                  return (
                    <g key={i}>
                      <title>{`${p.label}: ${p.value}`}</title>
                      <circle cx={x} cy={y} r={3.5} fill={accent} />
                      {i % labelStep === 0 && (
                        <text x={x} y={height - 10} textAnchor="middle" fontSize={10} fill="currentColor" className="text-slate-400">
                          {p.label.slice(0, 12)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </>
            )}
          </svg>
          {truncated && (
            <p className="text-xs text-slate-400">Showing first {MAX_CHART_POINTS} of {parsed.length} points.</p>
          )}
          <ul className="sr-only">
            {points.map((p, i) => (
              <li key={i}>{p.label}: {p.value}</li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function Detail({ slug, c, reloadKey, onChanged, settings }: {
  slug: string; c: Extract<PluginComponent, { type: 'detail' }>; reloadKey: number; onChanged: () => void; settings: SiteBrandingSettings;
}) {
  const { loading, data, error } = useSource(pluginApiUrl(slug, c.source), reloadKey);
  const [busy, setBusy] = useState<string | null>(null);
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  const fields: Column[] = c.fields ?? (obj
    ? Object.entries(obj)
        .filter(([k, v]) => !k.startsWith('_') && (v === null || v === undefined || typeof v !== 'object'))
        .map(([k]) => ({ key: k, label: k.replace(/[_.]/g, ' ') }))
    : []);

  const run = async (action: RowAction) => {
    const id = obj && obj.id !== undefined ? cellText(obj.id) : undefined;
    if (action.confirm && !(await confirmDialog({ title: action.label, message: action.confirm, confirmText: action.label, danger: action.tone === 'danger' }))) return;
    setBusy(action.label);
    try {
      const body = action.method === 'delete' || id === undefined ? undefined : { id };
      await callPlugin(pluginApiUrl(slug, action.path, id), action.method.toUpperCase(), body);
      onChanged();
    } catch (err) {
      await alertDialog({ title: `${action.label} failed`, message: err instanceof Error ? err.message : 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title={c.title}>
      {loading ? <Loading /> : error ? <Notice tone="error" text={error} /> : !obj ? (
        <p className="text-sm text-slate-400">Nothing here yet.</p>
      ) : (
        <div className="space-y-4">
          <dl className="divide-y divide-white/5 text-sm">
            {fields.map((f) => {
              const val = cellText(readKey(obj, f.key));
              return (
                <div key={f.key} className="py-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <dt className="text-slate-400 font-medium capitalize">{f.label}</dt>
                  <dd className="sm:col-span-2 text-slate-100 break-words">{val || '—'}</dd>
                </div>
              );
            })}
          </dl>
          {(c.actions?.length ?? 0) > 0 && (
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              {(c.actions ?? []).map((a) => (
                <button
                  key={a.label}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void run(a)}
                  className={`px-3 py-1.5 rounded text-xs font-semibold disabled:opacity-50 ${a.tone === 'danger' ? 'bg-red-600 text-white' : ''}`}
                  style={a.tone === 'danger' ? undefined : brandStyle(settings.adminColor)}
                >
                  {busy === a.label ? <Loader2 className="w-3 h-3 animate-spin inline" aria-label="Working" /> : a.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function renderComponent(
  c: PluginComponent,
  key: string,
  slug: string,
  reloadKey: number,
  onChanged: () => void,
  settings: SiteBrandingSettings
): ReactNode {
  switch (c.type) {
    case 'markdown':
      return <Card key={key}><Markdown text={c.text} /></Card>;
    case 'notice':
      return <Notice key={key} tone={c.tone} text={c.text} />;
    case 'stats':
      return <Stats key={key} slug={slug} c={c} reloadKey={reloadKey} />;
    case 'table':
      return <Table key={key} slug={slug} c={c} reloadKey={reloadKey} onChanged={onChanged} settings={settings} />;
    case 'form':
      return <Form key={key} slug={slug} c={c} reloadKey={reloadKey} onChanged={onChanged} settings={settings} formId={key} />;
    case 'download':
      return (
        <Card key={key} title={c.title}>
          {c.help && <p className="mb-3 text-sm text-slate-300">{c.help}</p>}
          <a href={pluginApiUrl(slug, c.path)} download className="inline-flex items-center gap-1.5 px-4 py-2 rounded border border-slate-700 text-sm font-semibold text-slate-100">
            <Download className="w-4 h-4" aria-hidden="true" />
            {c.label}
          </a>
        </Card>
      );
    case 'chart':
      return <Chart key={key} slug={slug} c={c} reloadKey={reloadKey} settings={settings} />;
    case 'detail':
      return <Detail key={key} slug={slug} c={c} reloadKey={reloadKey} onChanged={onChanged} settings={settings} />;
    case 'tabs':
      return <Tabs key={key} baseKey={key} slug={slug} c={c} reloadKey={reloadKey} onChanged={onChanged} settings={settings} />;
    default:
      return null;
  }
}

function Tabs({ baseKey, slug, c, reloadKey, onChanged, settings }: {
  baseKey: string; slug: string; c: Extract<PluginComponent, { type: 'tabs' }>; reloadKey: number; onChanged: () => void; settings: SiteBrandingSettings;
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const safeIdx = activeIdx < c.tabs.length ? activeIdx : 0;
  const activeTab = c.tabs[safeIdx];

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % c.tabs.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + c.tabs.length) % c.tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = c.tabs.length - 1;
    else return;
    e.preventDefault();
    setActiveIdx(next);
    tabRefs.current[next]?.focus();
  };

  if (!activeTab) return null;

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Sections" className="flex flex-wrap gap-2 border-b border-white/10 pb-2">
        {c.tabs.map((tab, i) => {
          const selected = i === safeIdx;
          return (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[i] = el; }}
              id={`${baseKey}-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${baseKey}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveIdx(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${selected ? '' : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'}`}
              style={selected ? brandStyle(settings.adminColor) : undefined}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`${baseKey}-panel-${activeTab.id}`}
        aria-labelledby={`${baseKey}-tab-${activeTab.id}`}
        className="space-y-4"
      >
        {activeTab.components.map((child, i) =>
          renderComponent(child, `${baseKey}-${activeTab.id}-${i}`, slug, reloadKey, onChanged, settings)
        )}
      </div>
    </div>
  );
}

export function PluginPageView({ page, settings }: { page: PluginPage; settings: SiteBrandingSettings }) {
  const [reloadKey, setReloadKey] = useState(0);
  const onChanged = useCallback(() => setReloadKey((k) => k + 1), []);
  return (
    <div className="space-y-6 max-w-5xl">
      <h1 className="text-2xl font-bold text-slate-100">{page.title}</h1>
      {page.components.map((c, i) => renderComponent(c, `${page.slug}-${page.id}-${i}`, page.slug, reloadKey, onChanged, settings))}
    </div>
  );
}
