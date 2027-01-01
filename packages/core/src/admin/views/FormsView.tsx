import { brandStyle, counted, failureMessage, plainErrorMessage } from '../ui';
import { formatSiteDateTime } from '../../shared/site-date';
import { confirmDialog } from '../components/Dialog';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, ClipboardList, Download, GripVertical, Inbox, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { ModalKeys } from '../components/ModalKeys';
import { useDraftGuard } from '../editor/unsaved-guard';

type FieldType = 'text' | 'email' | 'textarea' | 'select' | 'phone' | 'date' | 'number' | 'checkbox' | 'radio' | 'consent';

interface FormFieldItem {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
  /** Only while editing: the choices as typed, so a comma or space can be typed at all. */
  choices?: string;
  /** Only while editing: a new field whose key still follows its label. */
  autoKey?: boolean;
}

interface FormRecord {
  id: string;
  name: string;
  slug: string;
  fields: FormFieldItem[];
  notifyEmail: string | null;
  successMessage: string;
  createdAt: string;
}

interface SubmissionRecord {
  id: string;
  formId: string;
  data: Record<string, string>;
  createdAt: string;
}

interface FormsViewProps {
  settings: SiteBrandingSettings;
}

const FIELD_TYPES: Array<{ value: FieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'email', label: 'Email' },
  { value: 'textarea', label: 'Long text' },
  { value: 'select', label: 'Dropdown' },
  { value: 'phone', label: 'Phone' },
  { value: 'date', label: 'Date' },
  { value: 'number', label: 'Number' },
  { value: 'checkbox', label: 'Tick box' },
  { value: 'radio', label: 'Choice (radio)' },
  { value: 'consent', label: 'Consent tick box' },
];

const DEFAULT_FIELDS: FormFieldItem[] = [
  { key: 'name', label: 'Full Name', type: 'text', required: true },
  { key: 'email', label: 'Email Address', type: 'email', required: true },
  { key: 'message', label: 'Message', type: 'textarea', required: true },
];

const input = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const small = 'px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100';
const iconBtn = 'p-1 rounded text-slate-400 hover:text-slate-100 disabled:opacity-30';

/** "Phone number" → "phone_number" (form keys allow letters, digits and _). */
const keyFromLabel = (label: string) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1') || 'field';

/** `base`, or `base_2`, `base_3`… when another field already uses it (answers are stored by key). */
export function freeKey(base: string, taken: string[]): string {
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
  return key;
}

/** A new label for field `index`; the key of a new field follows it until someone edits the key. */
export function relabel(fields: FormFieldItem[], index: number, label: string): FormFieldItem[] {
  const others = fields.filter((_, i) => i !== index).map((f) => f.key);
  return fields.map((f, i) => (i === index ? { ...f, label, ...(f.autoKey ? { key: freeKey(keyFromLabel(label), others) } : {}) } : f));
}

/** The fields as the server stores them, without the editing helpers. */
export function fieldsToSave(fields: FormFieldItem[]): FormFieldItem[] {
  return fields.map(({ choices, autoKey: _autoKey, options, ...f }) =>
    f.type === 'select' || f.type === 'radio'
      ? { ...f, options: choices === undefined ? options ?? [] : choices.split(',').map((o) => o.trim()).filter(Boolean) }
      : f
  );
}

interface Draft {
  id: string | null;
  name: string;
  slug: string;
  notifyEmail: string;
  successMessage: string;
  fields: FormFieldItem[];
}

const emptyDraft = (): Draft => ({
  id: null,
  name: '',
  slug: '',
  notifyEmail: '',
  successMessage: 'Thank you! Your message has been received.',
  fields: DEFAULT_FIELDS.map((f) => ({ ...f })),
});

export function FormsView({ settings }: FormsViewProps) {
  const [forms, setForms] = useState<FormRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const openDraft = useDraftGuard(draft, (next) => { setError(null); setDraft(next); });
  const [saving, setSaving] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  // Submissions viewer
  const [activeForm, setActiveForm] = useState<FormRecord | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subsError, setSubsError] = useState<string | null>(null);

  const loadForms = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/v1/forms');
      const json = (await res.json()) as { success: boolean; data?: { items: FormRecord[] }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to load forms.');
      setForms(json.data.items);
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load forms.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadForms();
  }, [loadForms]);

  const setFields = (update: (fields: FormFieldItem[]) => FormFieldItem[]) =>
    setDraft((d) => (d ? { ...d, fields: update(d.fields) } : d));
  const patchField = (index: number, patch: Partial<FormFieldItem>) =>
    setFields((fields) => fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  const moveField = (from: number, to: number) =>
    setFields((fields) => {
      if (to < 0 || to >= fields.length || from === to) return fields;
      const next = [...fields];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item!);
      return next;
    });

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const body = {
        name: draft.name,
        notifyEmail: draft.notifyEmail.trim(),
        successMessage: draft.successMessage,
        fields: fieldsToSave(draft.fields),
      };
      const res = draft.id
        ? await fetch(`/api/v1/forms/${draft.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        : await fetch('/api/v1/forms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, slug: draft.slug.trim() || undefined, notifyEmail: body.notifyEmail || undefined }),
          });
      const json = (await res.json()) as { success: boolean; error?: { message: string; details?: Array<{ message: string }> } };
      if (!res.ok || !json.success) {
        throw new Error([json.error?.message ?? 'Failed to save the form.', ...(json.error?.details?.map((d) => d.message) ?? [])].join(' '));
      }
      setDraft(null);
      await loadForms();
    } catch (err) {
      setError(plainErrorMessage(err, 'Error saving the form.'));
    } finally {
      setSaving(false);
    }
  };

  const handleViewSubmissions = async (form: FormRecord) => {
    setActiveForm(form);
    setLoadingSubs(true);
    setSubsError(null);
    try {
      const res = await fetch(`/api/v1/forms/${form.id}/submissions`);
      const json = (await res.json()) as { success: boolean; data?: { items: SubmissionRecord[] }; error?: { message: string } };
      if (res.ok && json.success && json.data) setSubmissions(json.data.items);
      else throw new Error(json.error?.message ?? 'Could not load the submissions.');
    } catch (err) {
      setSubmissions([]);
      setSubsError(plainErrorMessage(err, 'Could not load the submissions.'));
    } finally {
      setLoadingSubs(false);
    }
  };

  const handleDelete = async (form: FormRecord) => {
    if (!(await confirmDialog({ title: `Delete the form "${form.name}"?`, message: 'All its submissions are deleted too. This cannot be undone.', confirmText: 'Delete form', danger: true }))) return;
    const res = await fetch(`/api/v1/forms/${form.id}`, { method: 'DELETE' });
    if (res.ok) {
      if (activeForm?.id === form.id) setActiveForm(null);
      await loadForms();
    } else setError(await failureMessage(res, 'Failed to delete the form.'));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-blue-400" aria-hidden="true" /> Form Builder
          </h1>
          <p className="text-sm text-slate-400 mt-1">Create forms with spam protection and add them to any post with the Form block.</p>
        </div>
        <button
          type="button"
          onClick={() => setDraft(emptyDraft())}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" aria-hidden="true" /> New Form
        </button>
      </div>

      {error && !draft && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading forms...
        </div>
      ) : loadError && forms.length === 0 ? (
        <LoadErrorState what="forms" detail={loadError} onRetry={() => void loadForms()} />
      ) : forms.length === 0 ? (
        <EmptyState title="No forms created yet." purpose="Forms collect messages and leads from your visitors. Click “New Form” to build your first one." />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {forms.map((form) => (
            <div key={form.id} className="rounded-3xl glass p-5 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-100">{form.name}</h2>
                  <p className="text-xs text-slate-400 font-mono mt-0.5">
                    address name: {form.slug} • {counted(form.fields.length, 'field')}{form.notifyEmail ? ` • emails ${form.notifyEmail}` : ''}
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        id: form.id,
                        name: form.name,
                        slug: form.slug,
                        notifyEmail: form.notifyEmail ?? '',
                        successMessage: form.successMessage,
                        fields: form.fields.map((f) => ({ ...f })),
                      })
                    }
                    className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                    aria-label={`Edit ${form.name}`}
                  >
                    <Pencil className="w-4 h-4" aria-hidden="true" />
                  </button>
                  <BusyButton
                    type="button"
                    onClick={() => handleDelete(form)}
                    className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${form.name}`}
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </BusyButton>
                </div>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => void handleViewSubmissions(form)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  <Inbox className="w-3.5 h-3.5" aria-hidden="true" /> View Submissions
                </button>
                <a
                  href={`/api/v1/forms/${form.id}/submissions.csv`}
                  download
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" /> Export CSV
                </a>
              </div>
            </div>
          ))}
        </div>
      )}

      {activeForm && (
        <div className="rounded-3xl glass p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-100">Submissions — {activeForm.name}</h2>
            <button type="button" onClick={() => setActiveForm(null)} className="text-slate-400 hover:text-slate-50" aria-label="Close submissions">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          {loadingSubs ? (
            <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
          ) : subsError ? (
            <div role="alert" className="text-sm text-red-300">
              <p>Mayo could not load the submissions. They are safe — this screen just could not reach the server.</p>
              <p className="text-xs mt-1">{subsError}</p>
              <button type="button" onClick={() => void handleViewSubmissions(activeForm)} className="mt-3 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-900 text-sm font-semibold">Try again</button>
            </div>
          ) : submissions.length === 0 ? (
            <p className="text-sm text-slate-400">No submissions received yet.</p>
          ) : (
            <div className="space-y-3">
              {submissions.map((sub) => (
                <div key={sub.id} className="p-4 rounded-md border border-slate-800 bg-slate-950/60 space-y-1 text-xs">
                  <p className="text-slate-400 mb-2">{formatSiteDateTime(sub.createdAt, settings)}</p>
                  {Object.entries(sub.data).map(([k, v]) => (
                    <p key={k} className="text-slate-200">
                      <span className="font-semibold text-slate-400">{activeForm.fields.find((f) => f.key === k)?.label ?? k}:</span> {v}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {draft && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
          <div role="dialog" aria-modal="true" aria-labelledby="form-editor-title" className="max-w-2xl w-full rounded-3xl glass-strong p-6 shadow-2xl my-8">
            <ModalKeys onClose={() => setDraft(null)} error={error} />
            <div className="flex items-center justify-between mb-4">
              <h2 id="form-editor-title" className="text-lg font-bold text-slate-100">{draft.id ? `Edit form: ${draft.name}` : 'Create form'}</h2>
              <button type="button" onClick={() => void openDraft(null)} className="text-slate-400 hover:text-slate-50" aria-label="Close">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="forms-form-name" className="block text-xs font-medium text-slate-300 mb-1">Form name</label>
                  <input id="forms-form-name" type="text" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Contact Us" className={input} />
                </div>
                <div>
                  <label htmlFor="forms-slug-optional" className="block text-xs font-medium text-slate-300 mb-1">
                    Slug {draft.id ? '(fixed: posts use it)' : '(optional)'}
                  </label>
                  <input id="forms-slug-optional" type="text" disabled={Boolean(draft.id)} value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} placeholder="contact-us" className={`${input} font-mono disabled:opacity-60`} />
                </div>
              </div>
              <div>
                <label htmlFor="forms-notification-email-optional" className="block text-xs font-medium text-slate-300 mb-1">Email new responses to (optional)</label>
                <input id="forms-notification-email-optional" type="email" value={draft.notifyEmail} onChange={(e) => setDraft({ ...draft, notifyEmail: e.target.value })} placeholder="leads@example.com" className={input} />
              </div>
              <div>
                <label htmlFor="forms-success-message" className="block text-xs font-medium text-slate-300 mb-1">Success message</label>
                <input id="forms-success-message" type="text" value={draft.successMessage} onChange={(e) => setDraft({ ...draft, successMessage: e.target.value })} className={input} />
              </div>

              <fieldset className="space-y-2 border-t border-slate-800 pt-3">
                <legend className="sr-only">Fields</legend>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-400">Fields (drag or use the arrows to reorder)</span>
                  <button
                    type="button"
                    onClick={() => setFields((f) => [...f, { key: freeKey('new_field', f.map((x) => x.key)), label: 'New field', type: 'text', required: false, autoKey: true }])}
                    className="text-xs text-blue-400 hover:text-blue-300"
                  >
                    + Add field
                  </button>
                </div>
                <ul className="space-y-2">
                  {draft.fields.map((f, idx) => (
                    <li
                      key={idx}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragEnd={() => setDragIndex(null)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null) moveField(dragIndex, idx);
                        setDragIndex(null);
                      }}
                      className={`p-2 rounded-md border border-slate-800 bg-slate-950/60 space-y-2 ${dragIndex === idx ? 'opacity-50' : ''}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <GripVertical className="w-4 h-4 text-slate-500 cursor-grab shrink-0" aria-hidden="true" />
                        <input
                          type="text"
                          required
                          aria-label={`Field ${idx + 1} label`}
                          value={f.label}
                          onChange={(e) => setFields((fields) => relabel(fields, idx, e.target.value))}
                          placeholder="Label"
                          className={`flex-1 min-w-[8rem] ${small}`}
                        />
                        <input
                          type="text"
                          required
                          pattern="[a-zA-Z][a-zA-Z0-9_]*"
                          aria-label={`Field ${idx + 1} key`}
                          value={f.key}
                          onChange={(e) => patchField(idx, { key: e.target.value, autoKey: false })}
                          placeholder="key"
                          className={`w-28 font-mono ${small}`}
                        />
                        <select aria-label={`Field ${idx + 1} type`} value={f.type} onChange={(e) => patchField(idx, { type: e.target.value as FieldType })} className={small}>
                          {FIELD_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>{t.label}</option>
                          ))}
                        </select>
                        <label className="flex items-center gap-1 text-[11px] text-slate-300">
                          <input type="checkbox" checked={f.required} onChange={(e) => patchField(idx, { required: e.target.checked })} /> Required
                        </label>
                        <button type="button" aria-label={`Move field ${f.label} up`} disabled={idx === 0} onClick={() => moveField(idx, idx - 1)} className={iconBtn}>
                          <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button type="button" aria-label={`Move field ${f.label} down`} disabled={idx === draft.fields.length - 1} onClick={() => moveField(idx, idx + 1)} className={iconBtn}>
                          <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove field ${f.label}`}
                          disabled={draft.fields.length === 1}
                          onClick={() => setFields((fields) => fields.filter((_, i) => i !== idx))}
                          className="p-1 rounded text-slate-400 hover:text-red-400 disabled:opacity-30"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      {(f.type === 'select' || f.type === 'radio') && (
                        <input
                          type="text"
                          required
                          aria-label={`Field ${idx + 1} choices, comma-separated`}
                          value={f.choices ?? (f.options ?? []).join(', ')}
                          onChange={(e) => patchField(idx, { choices: e.target.value })}
                          placeholder="Choices, comma-separated: Small, Medium, Large"
                          className={`w-full ${small}`}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </fieldset>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => void openDraft(null)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">
                  Cancel
                </button>
                <button type="submit" disabled={saving} className="px-4 py-2 rounded text-sm font-semibold disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                  {saving ? 'Saving...' : draft.id ? 'Save changes' : 'Create form'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
