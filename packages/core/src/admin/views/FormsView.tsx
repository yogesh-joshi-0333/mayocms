import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ClipboardList, Inbox, Loader2, Plus, Trash2, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface FormFieldItem {
  key: string;
  label: string;
  type: 'text' | 'email' | 'textarea' | 'select';
  required: boolean;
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

export function FormsView({ settings }: FormsViewProps) {
  const [forms, setForms] = useState<FormRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Submissions viewer
  const [activeForm, setActiveForm] = useState<FormRecord | null>(null);
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);

  // Create form state
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [notifyEmail, setNotifyEmail] = useState('');
  const [successMessage, setSuccessMessage] = useState(
    'Thank you! Your message has been received.'
  );
  const [fields, setFields] = useState<FormFieldItem[]>([
    { key: 'name', label: 'Full Name', type: 'text', required: true },
    { key: 'email', label: 'Email Address', type: 'email', required: true },
    { key: 'message', label: 'Message', type: 'textarea', required: true },
  ]);
  const [saving, setSaving] = useState(false);

  const loadForms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/forms');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: FormRecord[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load forms.');
      }
      setForms(json.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load forms.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadForms();
  }, [loadForms]);

  const handleAddField = () => {
    setFields((prev) => [
      ...prev,
      { key: `field_${prev.length + 1}`, label: 'New Field', type: 'text', required: false },
    ]);
  };

  const handleCreateForm = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/forms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          slug: slug.trim() || undefined,
          notifyEmail: notifyEmail.trim() || undefined,
          successMessage,
          fields,
        }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to create form.');
      }
      setShowCreate(false);
      setName('');
      setSlug('');
      await loadForms();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creating form.');
    } finally {
      setSaving(false);
    }
  };

  const handleViewSubmissions = async (form: FormRecord) => {
    setActiveForm(form);
    setLoadingSubs(true);
    try {
      const res = await fetch(`/api/v1/forms/${form.id}/submissions`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: SubmissionRecord[] };
      };
      if (res.ok && json.success && json.data) {
        setSubmissions(json.data.items);
      }
    } finally {
      setLoadingSubs(false);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/v1/forms/${id}`, { method: 'DELETE' });
    if (res.ok) {
      if (activeForm?.id === id) setActiveForm(null);
      await loadForms();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-blue-400" /> Form Builder
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Create interactive forms with Honeypot spam protection and embed them in any post.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.primaryColor)}
        >
          <Plus className="w-4 h-4" /> New Form
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading forms...
        </div>
      ) : forms.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center">
          <p className="text-slate-300 font-medium">No forms created yet.</p>
          <p className="text-xs text-slate-400 mt-1">
            Click &ldquo;New Form&rdquo; to build a contact or lead capture form.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {forms.map((form) => (
            <div
              key={form.id}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-base font-bold text-slate-100">{form.name}</h2>
                    <p className="text-xs text-slate-400 font-mono mt-0.5">
                      slug: {form.slug} • {form.fields.length} fields
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDelete(form.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${form.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => void handleViewSubmissions(form)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  <Inbox className="w-3.5 h-3.5" /> View Submissions
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Submissions Panel */}
      {activeForm && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-slate-100">
              Submissions — {activeForm.name}
            </h2>
            <button
              type="button"
              onClick={() => setActiveForm(null)}
              className="text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {loadingSubs ? (
            <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
          ) : submissions.length === 0 ? (
            <p className="text-sm text-slate-400">No submissions received yet.</p>
          ) : (
            <div className="space-y-3">
              {submissions.map((sub) => (
                <div
                  key={sub.id}
                  className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 space-y-1 text-xs"
                >
                  <p className="text-slate-400 mb-2">
                    {new Date(sub.createdAt).toLocaleString()}
                  </p>
                  {Object.entries(sub.data).map(([k, v]) => (
                    <p key={k} className="text-slate-200">
                      <span className="font-semibold text-slate-400">{k}:</span> {v}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Form Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
          <div className="max-w-lg w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl my-8">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-100">Create Form</h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateForm(e)} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="forms-form-name" className="block text-xs font-medium text-slate-300 mb-1">Form Name</label>
                  <input id="forms-form-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Contact Us"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="forms-slug-optional" className="block text-xs font-medium text-slate-300 mb-1">
                    Slug (optional)
                  </label>
                  <input id="forms-slug-optional"
                    type="text"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="contact-us"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="forms-notification-email-optional" className="block text-xs font-medium text-slate-300 mb-1">
                  Notification Email (optional)
                </label>
                <input id="forms-notification-email-optional"
                  type="email"
                  value={notifyEmail}
                  onChange={(e) => setNotifyEmail(e.target.value)}
                  placeholder="leads@example.com"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="forms-success-message" className="block text-xs font-medium text-slate-300 mb-1">
                  Success Message
                </label>
                <input id="forms-success-message"
                  type="text"
                  value={successMessage}
                  onChange={(e) => setSuccessMessage(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div className="space-y-2 border-t border-slate-800 pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase text-slate-400">Fields</span>
                  <button
                    type="button"
                    onClick={handleAddField}
                    className="text-xs text-blue-400 hover:text-blue-300"
                  >
                    + Add Field
                  </button>
                </div>

                {fields.map((f, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      required
                      value={f.label}
                      onChange={(e) =>
                        setFields((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, label: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Label"
                      className="col-span-4 px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100"
                    />
                    <input
                      type="text"
                      required
                      value={f.key}
                      onChange={(e) =>
                        setFields((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, key: e.target.value } : item
                          )
                        )
                      }
                      placeholder="key"
                      className="col-span-3 px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100"
                    />
                    <select
                      value={f.type}
                      onChange={(e) =>
                        setFields((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, type: e.target.value as FormFieldItem['type'] }
                              : item
                          )
                        )
                      }
                      className="col-span-3 px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100"
                    >
                      <option value="text">Text</option>
                      <option value="email">Email</option>
                      <option value="textarea">Textarea</option>
                    </select>
                    <label className="col-span-2 flex items-center gap-1 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={f.required}
                        onChange={(e) =>
                          setFields((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, required: e.target.checked } : item
                            )
                          )
                        }
                      />
                      Req
                    </label>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.primaryColor)}
                >
                  {saving ? 'Creating...' : 'Create Form'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
