import { brandStyle } from '../../shared/contrast';
import { useState, type FormEvent } from 'react';
import { Layers, Plus, Trash2, X } from 'lucide-react';
import type { CustomFieldType, CustomPostType, SiteBrandingSettings } from '../types';

interface SchemaBuilderViewProps {
  postTypes: CustomPostType[];
  settings: SiteBrandingSettings;
  onSchemaChanged: () => Promise<void>;
}

const FIELD_TYPES: Array<{ value: CustomFieldType; label: string }> = [
  { value: 'text', label: 'Text (Single Line)' },
  { value: 'textarea', label: 'Textarea (Multi-line)' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Boolean (Toggle)' },
  { value: 'date', label: 'Date' },
  { value: 'image', label: 'Image URL / Asset' },
  { value: 'select', label: 'Select Dropdown' },
];

export function SchemaBuilderView({
  postTypes,
  settings,
  onSchemaChanged,
}: SchemaBuilderViewProps) {
  const [selectedSlug, setSelectedSlug] = useState<string>(postTypes[0]?.slug ?? 'post');
  const [error, setError] = useState<string | null>(null);
  const [showNewTypeModal, setShowNewTypeModal] = useState(false);

  // New Post Type form
  const [slug, setSlug] = useState('');
  const [singularName, setSingularName] = useState('');
  const [pluralName, setPluralName] = useState('');
  const [description, setDescription] = useState('');
  const [creatingType, setCreatingType] = useState(false);

  // New Custom Field form
  const [fieldKey, setFieldKey] = useState('');
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldType, setFieldType] = useState<CustomFieldType>('text');
  const [isRequired, setIsRequired] = useState(false);
  const [selectOptions, setSelectOptions] = useState('');
  const [addingField, setAddingField] = useState(false);

  const activeType = postTypes.find((t) => t.slug === selectedSlug) ?? postTypes[0] ?? null;

  const handleCreatePostType = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingType(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/schema/post-types', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, singularName, pluralName, description }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { postType: CustomPostType };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to create post type.');
      }
      setShowNewTypeModal(false);
      setSlug('');
      setSingularName('');
      setPluralName('');
      setDescription('');
      await onSchemaChanged();
      setSelectedSlug(json.data.postType.slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creating post type.');
    } finally {
      setCreatingType(false);
    }
  };

  const handleDeletePostType = async (id: string, typeSlug: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/v1/schema/post-types/${id}`, { method: 'DELETE' });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to delete post type.');
      }
      await onSchemaChanged();
      if (selectedSlug === typeSlug) {
        setSelectedSlug('post');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error deleting post type.');
    }
  };

  const handleAddField = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeType) return;
    setAddingField(true);
    setError(null);
    try {
      const options =
        fieldType === 'select'
          ? selectOptions
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;

      const res = await fetch(`/api/v1/schema/post-types/${activeType.id}/fields`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldKey,
          fieldLabel,
          fieldType,
          isRequired,
          options,
        }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to add custom field.');
      }
      setFieldKey('');
      setFieldLabel('');
      setIsRequired(false);
      setSelectOptions('');
      await onSchemaChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error adding custom field.');
    } finally {
      setAddingField(false);
    }
  };

  const handleDeleteField = async (fieldId: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/v1/schema/fields/${fieldId}`, { method: 'DELETE' });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to delete field.');
      }
      await onSchemaChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error deleting field.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Layers className="w-6 h-6 text-blue-400" /> Post Types & Custom Fields
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Visually define Custom Post Types and structured ACF-style fields with zero migrations.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowNewTypeModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.primaryColor)}
        >
          <Plus className="w-4 h-4" /> New Post Type
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Post Types List */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2 h-fit">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-2 pb-1">
            Registered Post Types
          </h2>
          {postTypes.map((cpt) => {
            const isSelected = activeType?.id === cpt.id;
            const isBuiltin = cpt.slug === 'post' || cpt.slug === 'page';
            return (
              <div
                key={cpt.id}
                className={`flex items-center justify-between p-3 rounded-xl border transition cursor-pointer ${
                  isSelected
                    ? 'border-blue-500/60 bg-blue-500/10'
                    : 'border-slate-800/80 bg-slate-950/40 hover:border-slate-700'
                }`}
                onClick={() => setSelectedSlug(cpt.slug)}
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-100 truncate">{cpt.pluralName}</p>
                  <p className="text-xs text-slate-400 font-mono">
                    /{cpt.slug} • {cpt.fields.length} fields
                  </p>
                </div>
                {!isBuiltin && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeletePostType(cpt.id, cpt.slug);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${cpt.pluralName}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Custom Fields Builder */}
        <div className="lg:col-span-2 space-y-6">
          {activeType && (
            <>
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
                <div className="flex items-center justify-between border-b border-slate-800 pb-4 mb-4">
                  <div>
                    <h2 className="text-lg font-bold text-slate-100">
                      {activeType.pluralName} — Custom Fields
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      API Endpoint: <code className="text-blue-400">/api/v1/content/{activeType.slug}</code>
                    </p>
                  </div>
                </div>

                {activeType.fields.length === 0 ? (
                  <p className="text-sm text-slate-400 py-4">
                    No custom fields attached yet. Add a field below.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {activeType.fields.map((field) => (
                      <div
                        key={field.id}
                        className="flex items-center justify-between p-3.5 rounded-xl border border-slate-800 bg-slate-950/60"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-100">
                              {field.fieldLabel}
                            </span>
                            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                              {field.fieldType}
                            </span>
                            {field.isRequired && (
                              <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                                Required
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 font-mono mt-0.5">
                            key: {field.fieldKey}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteField(field.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                          aria-label={`Delete field ${field.fieldLabel}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add Field Form */}
              <form
                onSubmit={(e) => void handleAddField(e)}
                className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4"
              >
                <h3 className="text-base font-semibold text-slate-100">Add Custom Field</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="schema-builder-field-label" className="block text-xs font-medium text-slate-300 mb-1">
                      Field Label
                    </label>
                    <input id="schema-builder-field-label"
                      type="text"
                      required
                      value={fieldLabel}
                      onChange={(e) => setFieldLabel(e.target.value)}
                      placeholder="e.g., Client Name"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="schema-builder-field-key-api-key" className="block text-xs font-medium text-slate-300 mb-1">
                      Field Key (API key)
                    </label>
                    <input id="schema-builder-field-key-api-key"
                      type="text"
                      required
                      value={fieldKey}
                      onChange={(e) => setFieldKey(e.target.value)}
                      placeholder="e.g., client_name"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div>
                    <label htmlFor="schema-builder-field-type" className="block text-xs font-medium text-slate-300 mb-1">
                      Field Type
                    </label>
                    <select id="schema-builder-field-type"
                      value={fieldType}
                      onChange={(e) => setFieldType(e.target.value as CustomFieldType)}
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    >
                      {FIELD_TYPES.map((ft) => (
                        <option key={ft.value} value={ft.value}>
                          {ft.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-sm text-slate-200 pb-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isRequired}
                      onChange={(e) => setIsRequired(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-950"
                    />
                    Required Field
                  </label>
                </div>

                {fieldType === 'select' && (
                  <div>
                    <label htmlFor="schema-builder-select-choices-comma-separated" className="block text-xs font-medium text-slate-300 mb-1">
                      Select Choices (comma-separated)
                    </label>
                    <input id="schema-builder-select-choices-comma-separated"
                      type="text"
                      required
                      value={selectOptions}
                      onChange={(e) => setSelectOptions(e.target.value)}
                      placeholder="web, mobile, branding"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={addingField}
                    className="px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
                    style={brandStyle(settings.primaryColor)}
                  >
                    {addingField ? 'Adding...' : 'Add Field'}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      {/* New Post Type Modal */}
      {showNewTypeModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-100">Register Post Type</h2>
              <button
                type="button"
                onClick={() => setShowNewTypeModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreatePostType(e)} className="space-y-4">
              <div>
                <label htmlFor="schema-builder-slug-lowercase-hyphens" className="block text-xs font-medium text-slate-300 mb-1">
                  Slug (lowercase, hyphens)
                </label>
                <input id="schema-builder-slug-lowercase-hyphens"
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="portfolio"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="schema-builder-singular-name" className="block text-xs font-medium text-slate-300 mb-1">
                    Singular Name
                  </label>
                  <input id="schema-builder-singular-name"
                    type="text"
                    required
                    value={singularName}
                    onChange={(e) => setSingularName(e.target.value)}
                    placeholder="Portfolio Item"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="schema-builder-plural-name" className="block text-xs font-medium text-slate-300 mb-1">
                    Plural Name
                  </label>
                  <input id="schema-builder-plural-name"
                    type="text"
                    required
                    value={pluralName}
                    onChange={(e) => setPluralName(e.target.value)}
                    placeholder="Portfolios"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="schema-builder-description" className="block text-xs font-medium text-slate-300 mb-1">Description</label>
                <input id="schema-builder-description"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Client showcase projects"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewTypeModal(false)}
                  className="px-4 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingType}
                  className="px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.primaryColor)}
                >
                  {creatingType ? 'Creating...' : 'Create Post Type'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
