import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, Database, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { brandStyle, counted, plainErrorMessage, showOpenedForm } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { FIELD_TYPE_GROUPS, type ModelDefinition, type ModelField, type ModelFieldType } from './model-types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { useDraftGuard } from '../editor/unsaved-guard';

interface ModelsViewProps {
  settings: SiteBrandingSettings;
  /** Called after any change so the sidebar's data screens refresh. */
  onModelsChanged: () => void;
  onOpenRecords: (slug: string) => void;
}

type ListedModel = ModelDefinition & { recordCount: number };
type DraftField = Omit<ModelField, 'id'> & { id?: string; optionsText?: string; columnsText?: string };
interface Draft {
  originalSlug: string | null;
  slug: string;
  label: string;
  publicRead: boolean;
  publishable: boolean;
  ownerOnly: boolean;
  fields: DraftField[];
}
interface Impact {
  description: string;
  rowsAffected: number;
}
interface PendingConfirm {
  impact: Impact[];
  run: () => Promise<void>;
  cancel: () => void;
}

const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const TEXT_TYPES: ModelFieldType[] = ['text', 'richtext', 'slug', 'email', 'url'];
/** Types the database cannot keep unique or indexed. */
const NO_INDEX: ModelFieldType[] = ['richtext', 'json', 'manyToMany', 'multiselect', 'repeater'];

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: unknown;
    error?: { code: string; message: string; details?: unknown };
  };
  return { ok: res.ok && json.success === true, json };
}

function errorText(error?: { message: string; details?: unknown }): string {
  const details = Array.isArray(error?.details) ? (error.details as Array<{ path: string; message: string }>) : [];
  return [error?.message ?? 'Request failed.', ...details.map((d) => `${d.path}: ${d.message}`)].join(' ');
}

/** "Paint colour" → "paint_colour": the short name models and their fields need. */
export function toIdentifier(label: string): string {
  const name = label.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[_0-9]+|_+$/g, '');
  return name.slice(0, 40).replace(/_+$/, '');
}
/** A new short name follows its label until someone types their own. */
export function followLabel(current: string, oldLabel: string, newLabel: string): string {
  return current === '' || current === toIdentifier(oldLabel) ? toIdentifier(newLabel) : current;
}

/** "Day, Time" as the columns of repeating rows. A column that exists already keeps its short name, type and rules. */
export function typedColumns(typed: string, existing: NonNullable<ModelField['subFields']> = []): NonNullable<ModelField['subFields']> {
  const labels = [...new Set(typed.split(',').map((c) => c.trim()).filter(Boolean))];
  return labels.map((label) => existing.find((c) => c.label === label) ?? { name: toIdentifier(label), label, type: 'text' });
}

/** Rarely needed limits of a field. Open at first only when one is set; clearing it does not close the group. */
function AdvancedOptions({ startOpen, children }: { startOpen: boolean; children: ReactNode }) {
  const [open] = useState(startOpen);
  return (
    <details className="col-span-2 sm:col-span-6" open={open}>
      <summary className="text-xs text-slate-400 cursor-pointer">Advanced</summary>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">{children}</div>
    </details>
  );
}

export function ModelsView({ settings, onModelsChanged, onOpenRecords }: ModelsViewProps) {
  const [models, setModels] = useState<ListedModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const openDraft = useDraftGuard(draft, (next) => { setError(null); setDraft(next); });
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { ok, json } = await call('GET', '/api/v1/schema/models');
      if (ok) setModels((json.data as { items: ListedModel[] }).items);
      else setLoadError(errorText(json.error));
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load models.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs a change; a 409 CONFIRMATION_REQUIRED opens the impact dialog, which repeats it with confirm. */
  const runChange = async (attempt: (confirm: boolean) => Promise<Awaited<ReturnType<typeof call>>>) => {
    setError(null);
    const first = await attempt(false);
    if (first.ok) return true;
    if (first.json.error?.code === 'CONFIRMATION_REQUIRED') {
      const impact = (first.json.error.details as { impact: Impact[] }).impact;
      return new Promise<boolean>((resolve) => {
        setPending({
          impact,
          run: async () => {
            const second = await attempt(true);
            setPending(null);
            if (!second.ok) setError(errorText(second.json.error));
            resolve(second.ok);
          },
          cancel: () => {
            setPending(null);
            resolve(false);
          },
        });
      });
    }
    setError(errorText(first.json.error));
    return false;
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    const body = {
      slug: draft.slug.trim(),
      label: draft.label.trim(),
      publicRead: draft.publicRead,
      ...(draft.publishable ? { publishable: true } : {}),
      ...(draft.ownerOnly ? { ownerOnly: true } : {}),
      fields: draft.fields.map(({ optionsText, columnsText, ...f }) => {
        const out: Record<string, unknown> = { ...f };
        for (const key of ['min', 'max', 'pattern', 'target', 'expression'] as const) if (out[key] === '' || out[key] === undefined) delete out[key];
        if (f.type === 'computed') {
          for (const key of ['min', 'max', 'pattern', 'required', 'unique', 'default', 'index'] as const) delete out[key];
        } else delete out.expression;
        if (f.type === 'select' || f.type === 'multiselect') out.options = (optionsText ?? '').split(',').map((o) => o.trim()).filter(Boolean);
        else delete out.options;
        if (f.type === 'repeater') out.subFields = typedColumns(columnsText ?? '', f.subFields);
        else delete out.subFields;
        if (NO_INDEX.includes(f.type)) for (const key of ['unique', 'index'] as const) delete out[key];
        if (f.type !== 'belongsTo' && f.type !== 'manyToMany') delete out.target;
        return out;
      }),
    };
    const ok = await runChange((confirm) =>
      draft.originalSlug
        ? call('PUT', `/api/v1/schema/models/${draft.originalSlug}`, { ...body, confirm })
        : call('POST', '/api/v1/schema/models', body)
    );
    setSaving(false);
    if (ok) {
      setDraft(null);
      await load();
      onModelsChanged();
    }
  };

  const remove = async (model: ListedModel) => {
    const ok = await runChange((confirm) => call('DELETE', `/api/v1/schema/models/${model.slug}${confirm ? '?confirm=true' : ''}`));
    if (ok) {
      await load();
      onModelsChanged();
    }
  };

  const edit = (m: ModelDefinition | null) =>
    void openDraft(
      m
        ? { originalSlug: m.slug, slug: m.slug, label: m.label, publicRead: m.publicRead, publishable: Boolean(m.publishable), ownerOnly: Boolean(m.ownerOnly), fields: m.fields.map((f) => ({ ...f, optionsText: f.options?.join(', '), columnsText: f.subFields?.map((c) => c.label).join(', ') })) }
        : { originalSlug: null, slug: '', label: '', publicRead: false, publishable: false, ownerOnly: false, fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] }
    );

  const setField = (i: number, patch: Partial<DraftField>) =>
    setDraft((d) => (d ? { ...d, fields: d.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) } : d));

  // A failed save is told next to the Save button; the form can be far below the top of the page.
  const errorBox = error && (
    <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
      {error}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Database className="w-6 h-6 text-blue-400" aria-hidden="true" /> Models
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Each model gets its own database table, REST API at <code>/api/v1/models/&lt;slug&gt;</code>, admin screens and role permissions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => edit(null)}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New model
        </button>
      </div>

      {!draft && errorBox}

      <div className="rounded-3xl glass p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading models...</p>
        ) : loadError && models.length === 0 ? (
          <LoadErrorState what="models" detail={loadError} onRetry={() => void load()} />
        ) : models.length === 0 ? (
          <EmptyState title="No models yet." purpose="A model is a custom table of your own data, such as events or products. Create the first one." />
        ) : (
          <ul className="divide-y divide-slate-800">
            {models.map((m) => (
              <li key={m.slug} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-100">
                    {m.label} <span className="font-mono text-xs text-slate-400">{m.slug}</span>
                  </p>
                  <p className="text-xs text-slate-400">
                    {counted(m.fields.length, 'field')} · {counted(m.recordCount, 'record')} · {m.publicRead ? 'public read' : 'private'}
                    {m.publishable ? ' · draft/published' : ''}
                    {m.ownerOnly ? ' · owner-only' : ''}
                  </p>
                  {m.file && (
                    <p className="text-xs text-amber-300">
                      Defined in <span className="font-mono">{m.file}</span>: read-only here, edit the file to change it.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button type="button" onClick={() => onOpenRecords(m.slug)} className="px-3 py-1.5 rounded text-sm text-slate-200 hover:bg-slate-800">
                    Records
                  </button>
                  {!m.file && (
                    <>
                      <button type="button" onClick={() => edit(m)} aria-label={`Edit model ${m.label}`} className="p-1.5 rounded text-slate-300 hover:bg-slate-800">
                        <Pencil className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button type="button" onClick={() => void remove(m)} aria-label={`Delete model ${m.label}`} className="p-1.5 rounded text-red-400 hover:bg-red-500/10">
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {draft && (
        <form key={draft.originalSlug ?? 'new'} ref={showOpenedForm} onSubmit={(e) => void save(e)} className="scroll-mt-24 rounded-3xl glass p-6 space-y-4" aria-labelledby="model-form-title">
          <div className="flex items-center justify-between">
            <h2 id="model-form-title" className="text-base font-bold text-slate-100">
              {draft.originalSlug ? `Edit ${draft.originalSlug}` : 'New model'}
            </h2>
            <button type="button" onClick={() => void openDraft(null)} aria-label="Close model form" className="text-slate-400 hover:text-slate-100">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="model-label" className="block text-sm font-medium text-slate-200 mb-1">Label</label>
              <input
                id="model-label"
                required
                value={draft.label}
                onChange={(e) => setDraft({ ...draft, label: e.target.value, slug: draft.originalSlug ? draft.slug : followLabel(draft.slug, draft.label, e.target.value) })}
                placeholder="Product"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="model-slug" className="block text-sm font-medium text-slate-200 mb-1">Short name (slug)</label>
              <input id="model-slug" required value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} placeholder="product" className={`${inputCls} font-mono`} />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-200 sm:mt-7">
              <input type="checkbox" checked={draft.publicRead} onChange={(e) => setDraft({ ...draft, publicRead: e.target.checked })} />
              Anyone can read records (public)
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-200 sm:col-span-3">
              <input type="checkbox" checked={draft.publishable} onChange={(e) => setDraft({ ...draft, publishable: e.target.checked })} />
              Drafts first: a record stays hidden until someone with the publish permission publishes it
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-200 sm:col-span-3">
              <input type="checkbox" checked={draft.ownerOnly} onChange={(e) => setDraft({ ...draft, ownerOnly: e.target.checked })} />
              Each person sees only their own records
            </label>
          </div>

          <fieldset className="space-y-3">
            <legend className="text-sm font-semibold text-slate-100 mb-2">Fields</legend>
            {draft.fields.map((f, i) => {
              const id = `field-${i}`;
              return (
                <div key={f.id ?? i} className="rounded-2xl border border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-6 gap-2 items-end">
                  <div>
                    <label htmlFor={`${id}-label`} className="block text-xs text-slate-300 mb-1">Label</label>
                    <input
                      id={`${id}-label`}
                      required
                      value={f.label}
                      onChange={(e) => setField(i, { label: e.target.value, ...(f.id ? {} : { name: followLabel(f.name, f.label, e.target.value) }) })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-name`} className="block text-xs text-slate-300 mb-1">Short name</label>
                    <input id={`${id}-name`} required value={f.name} onChange={(e) => setField(i, { name: e.target.value })} className={`${inputCls} font-mono`} />
                  </div>
                  <div>
                    <label htmlFor={`${id}-type`} className="block text-xs text-slate-300 mb-1">Type</label>
                    <select
                      id={`${id}-type`}
                      value={f.type}
                      disabled={Boolean(f.id)}
                      onChange={(e) => setField(i, { type: e.target.value as ModelFieldType })}
                      className={inputCls}
                    >
                      {FIELD_TYPE_GROUPS.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.types.map(([value, name]) => (
                            <option key={value} value={value}>{name}</option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  {f.type === 'select' || f.type === 'multiselect' ? (
                    <div className="sm:col-span-2">
                      <label htmlFor={`${id}-options`} className="block text-xs text-slate-300 mb-1">Options (comma separated)</label>
                      <input id={`${id}-options`} value={f.optionsText ?? ''} onChange={(e) => setField(i, { optionsText: e.target.value })} className={inputCls} />
                    </div>
                  ) : f.type === 'repeater' ? (
                    <div className="sm:col-span-2">
                      <label htmlFor={`${id}-columns`} className="block text-xs text-slate-300 mb-1">Columns (comma separated)</label>
                      <input id={`${id}-columns`} required value={f.columnsText ?? ''} onChange={(e) => setField(i, { columnsText: e.target.value })} placeholder="Day, Time" className={inputCls} />
                    </div>
                  ) : f.type === 'belongsTo' || f.type === 'manyToMany' ? (
                    <div className="sm:col-span-2">
                      <label htmlFor={`${id}-target`} className="block text-xs text-slate-300 mb-1">Related model</label>
                      <select id={`${id}-target`} required disabled={Boolean(f.id)} value={f.target ?? ''} onChange={(e) => setField(i, { target: e.target.value })} className={inputCls}>
                        <option value="">Choose…</option>
                        {[...new Set([...models.map((m) => m.slug), draft.slug].filter(Boolean))].map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  ) : f.type === 'computed' ? (
                    <div className="sm:col-span-2">
                      <label htmlFor={`${id}-expression`} className="block text-xs text-slate-300 mb-1">Expression</label>
                      <input
                        id={`${id}-expression`}
                        required
                        maxLength={500}
                        value={f.expression ?? ''}
                        onChange={(e) => setField(i, { expression: e.target.value })}
                        placeholder="round(price * 1.2, 2)"
                        aria-describedby="expression-help"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  ) : (
                    <div className="hidden sm:block sm:col-span-2" />
                  )}
                  <div className="flex items-center gap-3 flex-wrap">
                    {f.type !== 'computed' && (
                      <>
                        <label className="flex items-center gap-1 text-xs text-slate-200">
                          <input type="checkbox" checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} /> Required
                        </label>
                        {!NO_INDEX.includes(f.type) && <label className="flex items-center gap-1 text-xs text-slate-200">
                          <input type="checkbox" checked={Boolean(f.unique)} onChange={(e) => setField(i, { unique: e.target.checked })} /> Unique
                        </label>}
                        {!NO_INDEX.includes(f.type) && <label className="flex items-center gap-1 text-xs text-slate-200">
                          <input type="checkbox" checked={Boolean(f.index)} onChange={(e) => setField(i, { index: e.target.checked })} /> Indexed
                        </label>}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, fields: draft.fields.filter((_, j) => j !== i) })}
                      aria-label={`Remove field ${f.name || i + 1}`}
                      className="p-1 rounded text-red-400 hover:bg-red-500/10"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                  {(TEXT_TYPES.includes(f.type) || f.type === 'number' || f.type === 'decimal') && (
                    <AdvancedOptions startOpen={f.min !== undefined || f.max !== undefined || Boolean(f.pattern)}>
                      <div>
                        <label htmlFor={`${id}-min`} className="block text-xs text-slate-300 mb-1">{TEXT_TYPES.includes(f.type) ? 'Min length' : 'Min'}</label>
                        <input id={`${id}-min`} type="number" value={f.min ?? ''} onChange={(e) => setField(i, { min: e.target.value === '' ? undefined : Number(e.target.value) })} className={inputCls} />
                      </div>
                      <div>
                        <label htmlFor={`${id}-max`} className="block text-xs text-slate-300 mb-1">{TEXT_TYPES.includes(f.type) ? 'Max length' : 'Max'}</label>
                        <input id={`${id}-max`} type="number" value={f.max ?? ''} onChange={(e) => setField(i, { max: e.target.value === '' ? undefined : Number(e.target.value) })} className={inputCls} />
                      </div>
                      {TEXT_TYPES.includes(f.type) && (
                        <div className="col-span-2">
                          <label htmlFor={`${id}-pattern`} className="block text-xs text-slate-300 mb-1">Pattern the text must match (regular expression)</label>
                          <input id={`${id}-pattern`} value={f.pattern ?? ''} onChange={(e) => setField(i, { pattern: e.target.value })} className={`${inputCls} font-mono`} />
                        </div>
                      )}
                    </AdvancedOptions>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => setDraft({ ...draft, fields: [...draft.fields, { name: '', label: '', type: 'text' }] })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-sm text-slate-200 hover:bg-slate-800"
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> Add field
            </button>
          </fieldset>
          <p className="text-xs text-slate-400">
            Renaming or removing fields or the model asks for confirmation and takes a backup first. A field's type cannot change; remove it and add a new one.
          </p>
          {draft.fields.some((f) => f.type === 'computed') && <p id="expression-help" className="text-xs text-slate-400">
            Calculated fields are worked out when records are read and cannot be edited. Expressions use field names, numbers, 'text', + - * / %, comparisons, &amp;&amp; || !, a ? b : c and
            concat, upper, lower, round, min, max, len, coalesce, if.
          </p>}
          {errorBox}
          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
              {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Save Model
            </button>
          </div>
        </form>
      )}

      {pending && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div role="alertdialog" aria-modal="true" aria-labelledby="impact-title" className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 space-y-4">
            <h3 id="impact-title" className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-400" aria-hidden="true" /> Confirm data change
            </h3>
            <ul className="text-sm text-slate-200 space-y-1 list-disc pl-5">
              {pending.impact.map((i) => (
                <li key={i.description}>
                  {i.description}: <strong>{i.rowsAffected}</strong> {i.rowsAffected === 1 ? 'row' : 'rows'} affected
                </li>
              ))}
            </ul>
            <p className="text-xs text-slate-400">A backup is taken automatically before the change (Tools → Backups).</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={pending.cancel} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">
                Cancel
              </button>
              <button type="button" onClick={() => void pending.run()} className="px-4 py-2 rounded text-sm font-semibold text-white bg-red-600 hover:bg-red-700">
                Back up and apply
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
