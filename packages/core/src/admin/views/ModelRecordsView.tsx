import { isoToSiteInput, siteInputToIso } from '../../shared/site-date';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { confirmDialog } from '../components/Dialog';
import { ArrowLeft, Loader2, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { brandStyle, counted, plainErrorMessage, plainStatusLabel } from '../ui';
import { formatSiteDateTime, SiteDateSettings } from '../../shared/site-date';

import type { SiteBrandingSettings } from '../types';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { RichTextInput } from '../components/RichTextInput';
import { isPictureUrl } from '../../shared/picture-url';
import type { AccessibleModel, ModelField } from './model-types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { PageSizeSelect, SortButton, type AdminPageSize, type SortDirection } from '../components/AdminList';

type Rec = Record<string, unknown> & { id: string };

interface ModelRecordsViewProps {
  model: AccessibleModel;
  settings: SiteBrandingSettings;
  /** 'list', 'new' or a record id to edit. */
  mode: string;
  onNavigate: (path: string) => void;
}

const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

interface Reply {
  success?: boolean;
  data?: unknown;
  error?: { message: string; details?: Array<{ path: string; message: string }> };
}

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (!res) return { ok: false, json: { error: { message: 'No connection to the server. Check your connection and try again.' } } as Reply };
  const json = (await res.json().catch(() => ({}))) as Reply;
  return { ok: res.ok && json.success === true, json };
}

/** A short label for a record: its first plain string value, else its id. */
function recordLabel(rec: Rec): string {
  const hit = Object.entries(rec).find(([k, v]) => !['id', 'created_at', 'updated_at'].includes(k) && typeof v === 'string' && v && !v.startsWith('<'));
  return hit ? String(hit[1]) : rec.id;
}

/** Columns without an order of their own. */
const UNSORTED = new Set<ModelField['type']>(['belongsTo', 'computed', 'multiselect', 'repeater', 'media']);

function cellText(f: ModelField, v: unknown, settings: SiteDateSettings = {}): string {
  if (v === null || v === undefined) return '';
  if (f.type === 'boolean') return v ? 'Yes' : 'No';
  if (f.type === 'datetime') return formatSiteDateTime(String(v), settings);
  if (Array.isArray(v)) return f.type === 'multiselect' ? v.join(', ') : f.type === 'repeater' ? counted(v.length, 'row') : `${v.length} linked`;
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v).replace(/<[^>]*>/g, '');
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

/** Options for relation fields: the target model's records (first 100). */
function useRelationOptions(model: AccessibleModel) {
  const [options, setOptions] = useState<Record<string, Rec[]>>({});
  useEffect(() => {
    const targets = [...new Set(model.fields.flatMap((f) => (f.target ? [f.target] : [])))];
    void Promise.all(
      targets.map(async (t) => {
        const { ok, json } = await call('GET', `/api/v1/models/${t}?limit=100&sort=created_at`);
        return [t, ok ? (json.data as { items: Rec[] }).items : []] as const;
      })
    ).then((entries) => setOptions(Object.fromEntries(entries)));
  }, [model]);
  return options;
}

export function ModelRecordsView({ model, settings, mode, onNavigate }: ModelRecordsViewProps) {
  const base = `/admin/data/${model.slug}`;
  return mode === 'list' ? (
    <RecordList model={model} settings={settings} onNavigate={onNavigate} base={base} />
  ) : (
    <RecordForm key={mode} model={model} settings={settings} recordId={mode === 'new' ? null : mode} onDone={() => onNavigate(base)} />
  );
}

function RecordList({ model, settings, onNavigate, base }: { model: AccessibleModel; settings: SiteBrandingSettings; onNavigate: (p: string) => void; base: string }) {
  const [items, setItems] = useState<Rec[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<AdminPageSize>(20);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ field: string; direction: SortDirection }>({ field: 'created_at', direction: 'desc' });
  const sortBy = (field: string) => {
    setPage(1);
    setSort((s) => ({ field, direction: s.field === field && s.direction === 'asc' ? 'desc' : 'asc' }));
  };
  const sortedAs = (field: string) => (sort.field === field ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const columns = model.fields.filter((f) => !['richtext', 'json', 'manyToMany'].includes(f.type)).slice(0, 4);
  if (model.publishable) columns.push(STATUS_FIELD);
  const filterable = model.fields.filter((f) => f.type === 'select' || f.type === 'boolean');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    const params = new URLSearchParams({ page: String(page), limit: String(perPage), sort: `${sort.direction === 'desc' ? '-' : ''}${sort.field}` });
    if (search.trim()) params.set('search', search.trim());
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    try {
      const { ok, json } = await call('GET', `/api/v1/models/${model.slug}?${params}`);
      if (ok) {
        const data = json.data as { items: Rec[]; pagination: { total: number } };
        setItems(data.items);
        setTotal(data.pagination.total);
      } else setLoadError(json.error?.message ?? 'Unable to load records.');
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load records.'));
    } finally {
      setLoading(false);
    }
  }, [model.slug, page, perPage, search, filters, sort]);

  useEffect(() => {
    void load();
  }, [load]);

  const remove = async (rec: Rec) => {
    if (!(await confirmDialog({ title: `Delete "${recordLabel(rec)}"?`, message: 'This cannot be undone.', confirmText: 'Delete', danger: true }))) return;
    const { ok, json } = await call('DELETE', `/api/v1/models/${model.slug}/${rec.id}`);
    if (ok) await load();
    else setError(json.error?.message ?? 'Unable to delete.');
  };
  const pages = Math.max(1, Math.ceil(total / perPage));

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">{model.label}</h1>
          <p className="text-sm text-slate-400 mt-1">
            {total} {total === 1 ? 'record' : 'records'} · API <code>/api/v1/models/{model.slug}</code>
          </p>
        </div>
        {model.can.create && (
          <button type="button" onClick={() => onNavigate(`${base}/new`)} className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white" style={brandStyle(settings.adminColor)}>
            <Plus className="w-4 h-4" aria-hidden="true" /> Add {model.label}
          </button>
        )}
      </div>

      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          void load();
        }}
        className="rounded-3xl glass p-4 flex flex-wrap items-end gap-3"
      >
        <div className="flex-1 min-w-48">
          <label htmlFor="records-search" className="block text-xs text-slate-300 mb-1">Search</label>
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" aria-hidden="true" />
            <input id="records-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} className={`${inputCls} pl-9`} />
          </div>
        </div>
        {filterable.map((f) => (
          <div key={f.name}>
            <label htmlFor={`filter-${f.name}`} className="block text-xs text-slate-300 mb-1">{f.label}</label>
            <select
              id={`filter-${f.name}`}
              value={filters[f.name] ?? ''}
              onChange={(e) => {
                setPage(1);
                setFilters({ ...filters, [f.name]: e.target.value });
              }}
              className={inputCls}
            >
              <option value="">Any</option>
              {(f.type === 'boolean' ? ['true', 'false'] : (f.options ?? [])).map((o) => (
                <option key={o} value={o}>{f.type === 'boolean' ? (o === 'true' ? 'Yes' : 'No') : o}</option>
              ))}
            </select>
          </div>
        ))}
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); setPage(1); }} label="Records per page" />
      </form>

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>
      )}

      <div className="rounded-3xl glass p-4 overflow-x-auto">
        {loading ? (
          <p className="text-sm text-slate-400 p-2">Loading...</p>
        ) : loadError && items.length === 0 ? (
          <LoadErrorState what="records" detail={loadError} onRetry={() => void load()} />
        ) : items.length === 0 ? (
          <EmptyState
            title={search.trim() || Object.values(filters).some(Boolean) ? 'No records match.' : 'No records yet.'}
            purpose={search.trim() || Object.values(filters).some(Boolean) ? 'Try a different search, or clear the filters above.' : 'Records you add to this model are listed here.'}
          />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-400">
                {columns.map((c) => (
                  <th key={c.name} scope="col" aria-sort={sortedAs(c.name)} className="px-2 py-2 font-medium">
                    {UNSORTED.has(c.type) ? c.label : <SortButton field={c.name} label={c.label} sort={sort} onSort={sortBy} />}
                  </th>
                ))}
                <th scope="col" aria-sort={sortedAs('updated_at')} className="px-2 py-2 font-medium"><SortButton field="updated_at" label="Updated" sort={sort} onSort={sortBy} /></th>
                <th scope="col" className="px-2 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {items.map((rec) => (
                <tr key={rec.id}>
                  {columns.map((c, i) => {
                    const text = c.name === 'status' ? plainStatusLabel(String(rec[c.name] ?? '')) : cellText(c, rec[c.name], settings);
                    return (
                      <td key={c.name} className="px-2 py-2 text-slate-100">
                        {i === 0 && model.can.update && text
                          ? <button type="button" onClick={() => onNavigate(`${base}/edit/${rec.id}`)} className="text-left font-medium hover:underline">{text}</button>
                          : c.type === 'media' && isPictureUrl(rec[c.name])
                            ? <img src={String(rec[c.name])} alt="" loading="lazy" className="h-10 w-14 rounded object-cover" />
                            : text}
                      </td>
                    );
                  })}
                  <td className="px-2 py-2 text-slate-400 whitespace-nowrap">{formatSiteDateTime(String(rec.updated_at), settings)}</td>
                  <td className="px-2 py-2 text-right whitespace-nowrap">
                    {model.can.update && (
                      <button type="button" onClick={() => onNavigate(`${base}/edit/${rec.id}`)} aria-label={`Edit ${recordLabel(rec)}`} className="p-1.5 rounded text-slate-300 hover:bg-slate-800">
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                    {model.can.delete && (
                      <button type="button" onClick={() => void remove(rec)} aria-label={`Delete ${recordLabel(rec)}`} className="p-1.5 rounded text-red-400 hover:bg-red-500/10">
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {pages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-end gap-2 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded text-slate-200 hover:bg-slate-800 disabled:opacity-40">Previous</button>
          <span className="text-slate-400">Page {page} of {pages}</span>
          <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded text-slate-200 hover:bg-slate-800 disabled:opacity-40">Next</button>
        </nav>
      )}
    </div>
  );
}

type Row = Record<string, unknown>;

/** The rows as the API takes them: empty rows left out, numbers as numbers. */
export function rowsToSave(columns: NonNullable<ModelField['subFields']>, rows: Row[]): Row[] {
  return rows
    .map((row) => Object.fromEntries(columns.map((c) => {
      const v = row[c.name];
      if (c.type === 'boolean') return [c.name, Boolean(v)];
      return [c.name, v === '' || v === undefined || v === null ? null : c.type === 'number' ? Number(v) : v];
    })))
    .filter((row) => Object.values(row).some((v) => v !== null && v !== false));
}

function RowsInput({ field, value, onChange }: { field: ModelField; value: Row[]; onChange: (rows: Row[]) => void }) {
  const columns = field.subFields ?? [];
  const setCell = (r: number, name: string, v: unknown) => onChange(value.map((row, i) => (i === r ? { ...row, [name]: v } : row)));
  return (
    <div role="group" aria-labelledby={`record-${field.name}-label`} className="space-y-2">
      {value.map((row, r) => (
        <div key={r} className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-800 p-2">
          {columns.map((c) => {
            const id = `record-${field.name}-${r}-${c.name}`;
            const v = row[c.name];
            return (
              <div key={c.name} className="min-w-32 flex-1">
                <label htmlFor={id} className="block text-xs text-slate-300 mb-1">{c.label}</label>
                {c.type === 'boolean' ? (
                  <input id={id} type="checkbox" checked={Boolean(v)} onChange={(e) => setCell(r, c.name, e.target.checked)} />
                ) : c.type === 'select' ? (
                  <select id={id} required={c.required} value={String(v ?? '')} onChange={(e) => setCell(r, c.name, e.target.value)} className={inputCls}>
                    <option value="">—</option>
                    {(c.options ?? []).map((o) => <option key={o} value={o}>{c.optionLabels?.[o] ?? o}</option>)}
                  </select>
                ) : (
                  <input id={id} type={c.type} step={c.type === 'number' ? 'any' : undefined} required={c.required} value={String(v ?? '')} onChange={(e) => setCell(r, c.name, e.target.value)} className={inputCls} />
                )}
              </div>
            );
          })}
          <button type="button" onClick={() => onChange(value.filter((_, i) => i !== r))} aria-label={`Remove row ${r + 1}`} className="p-2 rounded text-red-400 hover:bg-red-500/10">
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...value, {}])} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-sm text-slate-200 hover:bg-slate-800">
        <Plus className="w-4 h-4" aria-hidden="true" /> Add row
      </button>
    </div>
  );
}

function CheckList({ field, value, options, onChange }: { field: ModelField; value: string[]; options: Array<[string, string]>; onChange: (v: string[]) => void }) {
  if (options.length === 0) return <p className="text-xs text-slate-400">{field.type === 'manyToMany' ? 'No records to link yet.' : 'No choices yet.'}</p>;
  return (
    <div role="group" aria-labelledby={`record-${field.name}-label`} className="max-h-56 overflow-y-auto space-y-1.5 rounded border border-slate-700 bg-slate-950 p-3">
      {options.map(([id, label]) => (
        <label key={id} className="flex items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={value.includes(id)} onChange={(e) => onChange(e.target.checked ? [...value, id] : value.filter((x) => x !== id))} />
          {label}
        </label>
      ))}
    </div>
  );
}

const STATUS_FIELD: ModelField = { id: 'status', name: 'status', label: 'Status', type: 'select', options: ['draft', 'published'] };

/** Linked ids that are not among the loaded options (only the first 100 are): they need an option too, or a save drops the link. */
export function unlistedIds(value: unknown, options: Array<{ id: unknown }> = []): string[] {
  const linked = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && v !== '');
  const known = new Set(options.map((o) => String(o.id)));
  return linked.filter((id) => !known.has(id));
}

export function toInput(f: Pick<ModelField, 'type'>, v: unknown, timezone?: string | null): unknown {
  if (v === null || v === undefined) return f.type === 'manyToMany' || f.type === 'multiselect' || f.type === 'repeater' ? [] : f.type === 'boolean' ? false : '';
  if (f.type === 'json') return JSON.stringify(v, null, 2);
  if (f.type === 'datetime') return isoToSiteInput(v, timezone); // the zone the list shows
  return v;
}

function RecordForm({ model, settings, recordId, onDone }: { model: AccessibleModel; settings: SiteBrandingSettings; recordId: string | null; onDone: () => void }) {
  // The status select is a field of the form; computed fields are shown read only and never sent.
  const fields = model.publishable ? [STATUS_FIELD, ...model.fields] : model.fields;
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(fields.map((f) => [f.name, f === STATUS_FIELD ? 'draft' : toInput(f, null, settings.timezone)])));
  const [loading, setLoading] = useState(recordId !== null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [mediaFor, setMediaFor] = useState<string | null>(null);
  const relationOptions = useRelationOptions(model);
  const guard = useUnsavedGuard(JSON.stringify(values), !loading);

  useEffect(() => {
    if (!recordId) return;
    void call('GET', `/api/v1/models/${model.slug}/${recordId}`).then(({ ok, json }) => {
      if (ok) {
        const rec = json.data as Rec;
        setValues(Object.fromEntries(fields.map((f) => [f.name, toInput(f, rec[f.name], settings.timezone)])));
      } else setError(json.error?.message ?? 'Record not found.');
      setLoading(false);
    });
  }, [model, recordId]);

  const set = (name: string, v: unknown) => setValues((prev) => ({ ...prev, [name]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    const issues: Record<string, string> = {};
    for (const f of fields) {
      const v = values[f.name];
      if (f.type === 'computed' || (f === STATUS_FIELD && !model.can.publish)) continue;
      if (f.type === 'number') body[f.name] = v === '' ? null : Number(v);
      else if (f.type === 'repeater') body[f.name] = rowsToSave(f.subFields ?? [], v as Row[]);
      else if (f.type === 'datetime') body[f.name] = siteInputToIso(v, settings.timezone);
      else if (f.type === 'json') {
        try {
          body[f.name] = v === '' ? null : (JSON.parse(String(v)) as unknown);
        } catch {
          issues[f.name] = 'Not valid JSON.';
        }
      } else body[f.name] = v === '' ? null : v;
    }
    // The browser checks the other required fields itself.
    for (const f of fields) if (f.required && f.type === 'richtext' && !values[f.name]) issues[f.name] = 'Please fill in this field.';
    setFieldErrors(issues);
    if (Object.keys(issues).length > 0) return;
    setSaving(true);
    const { ok, json } = recordId
      ? await call('PATCH', `/api/v1/models/${model.slug}/${recordId}`, body)
      : await call('POST', `/api/v1/models/${model.slug}`, body);
    setSaving(false);
    if (ok) {
      guard.markSaved();
      return onDone();
    }
    setError(json.error?.message ?? 'Unable to save.');
    setFieldErrors(Object.fromEntries((json.error?.details ?? []).map((d) => [d.path, d.message])));
  };

  const control = (f: ModelField) => {
    const id = `record-${f.name}`;
    const v = values[f.name];
    const describedBy = fieldErrors[f.name] ? `${id}-error` : undefined;
    const common = { id, 'aria-invalid': Boolean(fieldErrors[f.name]), 'aria-describedby': describedBy };
    if (f === STATUS_FIELD && !model.can.publish) {
      return <input {...common} readOnly value={String(v)} className={`${inputCls} opacity-70`} />;
    }
    switch (f.type) {
      case 'computed':
        return <input {...common} readOnly value={v === null || v === undefined ? '' : String(v)} className={`${inputCls} opacity-70`} />;
      case 'boolean':
        return <input {...common} type="checkbox" checked={Boolean(v)} onChange={(e) => set(f.name, e.target.checked)} />;
      case 'richtext':
        return <RichTextInput id={id} labelId={`${id}-label`} value={String(v)} onChange={(html) => set(f.name, html)} invalid={Boolean(fieldErrors[f.name])} describedBy={describedBy} className={inputCls} />;
      case 'repeater':
        return <RowsInput field={f} value={v as Row[]} onChange={(rows) => set(f.name, rows)} />;
      case 'json':
        return <textarea {...common} rows={5} required={f.required} value={String(v)} onChange={(e) => set(f.name, e.target.value)} className={`${inputCls} font-mono`} />;
      case 'select':
        return (
          <select {...common} required={f.required} value={String(v)} onChange={(e) => set(f.name, e.target.value)} className={inputCls}>
            <option value="">—</option>
            {(f.options ?? []).map((o) => (
              <option key={o} value={o}>{f.optionLabels?.[o] ?? o}</option>
            ))}
          </select>
        );
      case 'belongsTo':
        return (
          <select {...common} required={f.required} value={String(v)} onChange={(e) => set(f.name, e.target.value)} className={inputCls}>
            <option value="">—</option>
            {(relationOptions[f.target!] ?? []).map((r) => (
              <option key={r.id} value={r.id}>{recordLabel(r)}</option>
            ))}
            {unlistedIds(v, relationOptions[f.target!]).map((rid) => (
              <option key={rid} value={rid}>Linked record {rid}</option>
            ))}
          </select>
        );
      case 'multiselect':
        return <CheckList field={f} value={v as string[]} options={(f.options ?? []).map((o) => [o, f.optionLabels?.[o] ?? o])} onChange={(ids) => set(f.name, ids)} />;
      case 'manyToMany':
        return (
          <CheckList
            field={f}
            value={v as string[]}
            options={[
              ...(relationOptions[f.target!] ?? []).map((r): [string, string] => [r.id, recordLabel(r)]),
              ...unlistedIds(v, relationOptions[f.target!]).map((rid): [string, string] => [rid, `Linked record ${rid}`]),
            ]}
            onChange={(ids) => set(f.name, ids)}
          />
        );
      case 'media':
        return (
          <div className="flex items-center gap-2">
            {isPictureUrl(v) && <img src={v} alt="" className="h-12 w-16 rounded object-cover shrink-0" />}
            <input {...common} required={f.required} value={String(v)} onChange={(e) => set(f.name, e.target.value)} className={inputCls} />
            <button type="button" onClick={() => setMediaFor(f.name)} className="px-3 py-2 rounded text-sm text-slate-200 hover:bg-slate-800 shrink-0">
              Choose
            </button>
          </div>
        );
      default: {
        // Long text (a text field with a "max" above 255) needs more than one line; the value stays plain text.
        if (f.type === 'text' && (f.max ?? 0) > 255) {
          return <textarea {...common} rows={5} maxLength={f.max} required={f.required} value={String(v)} onChange={(e) => set(f.name, e.target.value)} className={inputCls} />;
        }
        const type = f.type === 'number' || f.type === 'decimal' ? 'number' : f.type === 'datetime' ? 'datetime-local' : f.type === 'date' ? 'date' : f.type === 'email' ? 'email' : f.type === 'url' ? 'url' : 'text';
        return (
          <input
            {...common}
            type={type}
            step={f.type === 'decimal' || f.type === 'number' ? 'any' : undefined}
            required={f.required}
            value={String(v)}
            onChange={(e) => set(f.name, e.target.value)}
            className={inputCls}
          />
        );
      }
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <button type="button" onClick={onDone} className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-slate-100">
        <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to {model.label}
      </button>
      <h1 className="text-2xl font-bold text-slate-100">{recordId ? `Edit ${model.label}` : `New ${model.label}`}</h1>
      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>
      )}
      {loading ? (
        <p className="text-sm text-slate-400">Loading...</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="rounded-3xl glass p-6 space-y-4">
          {fields.map((f) => (
            <div key={f.name} className={f.type === 'boolean' ? 'flex items-center gap-2' : ''}>
              <label id={`record-${f.name}-label`} htmlFor={`record-${f.name}`} className={`block text-sm font-medium text-slate-200 ${f.type === 'boolean' ? 'order-2' : 'mb-1'}`}>
                {f.label}
                {f.type === 'computed' && ' (computed)'}
                {f === STATUS_FIELD && !model.can.publish && ' (needs the publish permission to change)'}
                {f.required && <span aria-hidden="true" className="text-red-400"> *</span>}
              </label>
              {f.help && <p className="text-xs text-slate-400 mb-1">{f.help}</p>}
              {control(f)}
              {fieldErrors[f.name] && (
                <p id={`record-${f.name}-error`} className="text-xs text-red-300 mt-1">{fieldErrors[f.name]}</p>
              )}
            </div>
          ))}
          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
              {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Save
            </button>
          </div>
        </form>
      )}
      <MediaLibraryModal
        open={mediaFor !== null}
        settings={settings}
        onClose={() => setMediaFor(null)}
        onSelect={(asset) => mediaFor && set(mediaFor, asset.url)}
      />
    </div>
  );
}
