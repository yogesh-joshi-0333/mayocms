import { brandStyle, plainErrorMessage } from '../ui';
import { confirmDialog } from '../components/Dialog';
import { useEffect, useState, type FormEvent } from 'react';
import { confirmLeave, useUnsavedGuard } from '../editor/unsaved-guard';
import { ArrowDown, ArrowUp, Check, Layers, Pencil, Plus, Trash2, X } from 'lucide-react';
import { fieldOptions } from '../components/CustomFieldInput';
import { IconPicker } from '../post-type-icons';
import type { CustomFieldDefinition, CustomFieldType, CustomPostType, SiteBrandingSettings } from '../types';
import { ModalKeys } from '../components/ModalKeys';

interface SchemaBuilderViewProps {
  postTypes: CustomPostType[];
  settings: SiteBrandingSettings;
  onSchemaChanged: () => Promise<void>;
}

const FIELD_TYPES: Array<{ value: CustomFieldType; label: string; help: string }> = [
  { value: 'text', label: 'Text', help: 'One line of text, e.g. a client name.' },
  { value: 'textarea', label: 'Long text', help: 'Several lines of plain text.' },
  { value: 'number', label: 'Number', help: 'A price, a rating, a quantity.' },
  { value: 'boolean', label: 'Yes / No', help: 'A checkbox, e.g. "Featured".' },
  { value: 'date', label: 'Date', help: 'A calendar date.' },
  { value: 'select', label: 'Dropdown', help: 'Pick one value from a list you define.' },
  { value: 'multiselect', label: 'Checkboxes', help: 'Pick several values from a list you define.' },
  { value: 'image', label: 'Image', help: 'An image from the media library (stores its URL).' },
  { value: 'media', label: 'Media file', help: 'Any media library file (stores its ID).' },
  { value: 'relation', label: 'Link to content', help: 'Link to items of another post type.' },
  { value: 'repeater', label: 'Repeating rows', help: 'A table of rows with the columns you define.' },
  { value: 'json', label: 'JSON (advanced)', help: 'Free-form structured data for developers.' },
];
const typeLabel = (t: string) => FIELD_TYPES.find((f) => f.value === t)?.label ?? t;
const NEEDS_LIST: CustomFieldType[] = ['select', 'multiselect', 'repeater'];

const input = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const labelCls = 'block text-xs font-medium text-slate-300 mb-1';
const iconBtn = 'p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent';

/** "Client Name" → "clientName" */
export function toFieldKey(label: string): string {
  const words = label.normalize('NFKD').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const key = words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join('');
  return /^[a-zA-Z]/.test(key) ? key.slice(0, 60) : key ? `field${key}`.slice(0, 60) : '';
}
const toSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const pluralize = (s: string) => (!s ? '' : /[^aeiou]y$/i.test(s) ? `${s.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/i.test(s) ? `${s}es` : `${s}s`);
const splitList = (s: string) => s.split(',').map((v) => v.trim()).filter(Boolean);

async function api(url: string, method: string, body?: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as { error?: { message: string; details?: Array<{ message: string }> } } | null;
  if (!res.ok) throw new Error([json?.error?.message ?? 'Request failed.', ...(json?.error?.details?.map((d) => d.message) ?? [])].join(' '));
}

const SUPPORTS: Array<{ key: keyof CustomPostType; label: string }> = [
  { key: 'hasArchive', label: 'Public list page' },
  { key: 'supportsEditor', label: 'Content editor' },
  { key: 'supportsThumbnail', label: 'Featured image' },
  { key: 'supportsExcerpt', label: 'Excerpt' },
];

export function SchemaBuilderView({ postTypes, settings, onSchemaChanged }: SchemaBuilderViewProps) {
  const [selectedSlug, setSelectedSlug] = useState<string>(postTypes[0]?.slug ?? 'post');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showNewTypeModal, setShowNewTypeModal] = useState(false);

  // New post type form
  const [singularName, setSingularName] = useState('');
  const [pluralName, setPluralName] = useState('');
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState({ plural: false, slug: false });
  const [description, setDescription] = useState('');
  const [newIcon, setNewIcon] = useState('file-text');
  const [creatingType, setCreatingType] = useState(false);

  // New field form
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldKey, setFieldKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [fieldType, setFieldType] = useState<CustomFieldType>('text');
  const [isRequired, setIsRequired] = useState(false);
  const [listText, setListText] = useState('');
  const [relationTarget, setRelationTarget] = useState('post');
  const [addingField, setAddingField] = useState(false);

  // Editing
  const [typeDraft, setTypeDraft] = useState<CustomPostType | null>(null);
  const [editField, setEditField] = useState<{ id: string; label: string; required: boolean; list: string } | null>(null);

  const activeType = postTypes.find((t) => t.slug === selectedSlug) ?? postTypes[0] ?? null;
  const guard = useUnsavedGuard(JSON.stringify(typeDraft), typeDraft !== null);
  useEffect(() => {
    const draft = activeType ? { ...activeType } : null;
    setTypeDraft(draft);
    guard.markSaved(JSON.stringify(draft));
    setEditField(null);
    // Only another type resets the form: adding or moving a field must not undo settings that are still being typed.
  }, [activeType?.id]);

  const run = async (work: () => Promise<void>, done?: string) => {
    setError(null);
    setNotice(null);
    try {
      await work();
      await onSchemaChanged();
      if (done) setNotice(done);
    } catch (err) {
      setError(plainErrorMessage(err, 'Something went wrong.'));
    }
  };

  const handleCreatePostType = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingType(true);
    // Settings that are still being typed stay open instead of giving way to the new type.
    const keepOpen = guard.isDirty();
    await run(async () => {
      await api('/api/v1/schema/post-types', 'POST', { slug, singularName, pluralName, description, icon: newIcon });
      setShowNewTypeModal(false);
      if (!keepOpen) setSelectedSlug(slug);
      setSingularName('');
      setPluralName('');
      setSlug('');
      setDescription('');
      setTouched({ plural: false, slug: false });
    }, keepOpen ? 'Post type created. Save the settings below, then open it in the list to add fields.' : 'Post type created. Add fields to it below.');
    setCreatingType(false);
  };

  const handleDeletePostType = async (cpt: CustomPostType) => {
    const n = cpt.postCount ?? 0;
    const warning = n > 0 ? ` This also deletes its ${n} item${n === 1 ? '' : 's'}.` : '';
    if (!(await confirmDialog({ title: `Delete the post type "${cpt.pluralName}"?`, message: `${warning.trim()} This cannot be undone.`.trim(), confirmText: 'Delete', danger: true }))) return;
    void run(async () => {
      await api(`/api/v1/schema/post-types/${cpt.id}`, 'DELETE');
      if (selectedSlug === cpt.slug) setSelectedSlug('post');
    }, `Deleted "${cpt.pluralName}".`);
  };

  const openType = async (cpt: CustomPostType) => {
    if (cpt.id !== activeType?.id && (await confirmLeave())) setSelectedSlug(cpt.slug);
  };

  const handleSaveType = () => {
    if (!typeDraft) return;
    const saved = JSON.stringify(typeDraft);
    const { singularName: s, pluralName: p, description: d, icon, menuPosition, hasArchive, supportsEditor, supportsThumbnail, supportsExcerpt } = typeDraft;
    void run(
      async () => {
        await api(`/api/v1/schema/post-types/${typeDraft.id}`, 'PATCH', {
          singularName: s,
          pluralName: p,
          description: d,
          icon,
          menuPosition,
          hasArchive,
          supportsEditor,
          supportsThumbnail,
          supportsExcerpt,
        });
        guard.markSaved(saved);
      },
      'Post type settings saved.'
    );
  };

  const handleAddField = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeType) return;
    setAddingField(true);
    const options = fieldType === 'relation' ? [relationTarget] : NEEDS_LIST.includes(fieldType) ? splitList(listText) : undefined;
    await run(async () => {
      await api(`/api/v1/schema/post-types/${activeType.id}/fields`, 'POST', { fieldKey, fieldLabel, fieldType, isRequired, options });
      setFieldLabel('');
      setFieldKey('');
      setKeyTouched(false);
      setIsRequired(false);
      setListText('');
    }, `Field "${fieldLabel}" added.`);
    setAddingField(false);
  };

  const moveField = (fields: CustomFieldDefinition[], index: number, dir: -1 | 1) => {
    const ids = fields.map((f) => f.id);
    [ids[index], ids[index + dir]] = [ids[index + dir]!, ids[index]!];
    void run(() => api(`/api/v1/schema/post-types/${activeType!.id}/field-order`, 'PUT', { fieldIds: ids }));
  };

  const saveField = (field: CustomFieldDefinition) => {
    if (!editField) return;
    const options = NEEDS_LIST.includes(field.fieldType) ? splitList(editField.list) : field.fieldType === 'relation' ? [editField.list] : undefined;
    void run(async () => {
      await api(`/api/v1/schema/fields/${field.id}`, 'PATCH', { fieldLabel: editField.label, isRequired: editField.required, ...(options ? { options } : {}) });
      setEditField(null);
    }, 'Field updated.');
  };

  const deleteField = async (field: CustomFieldDefinition) => {
    if (!(await confirmDialog({ title: `Delete the field "${field.fieldLabel}"?`, message: 'Values saved in this field are removed from every item. This cannot be undone.', confirmText: 'Delete field', danger: true }))) return;
    void run(() => api(`/api/v1/schema/fields/${field.id}`, 'DELETE'), `Field "${field.fieldLabel}" deleted.`);
  };

  const listInput = (type: CustomFieldType, value: string, onChange: (v: string) => void, id: string) =>
    type === 'relation' ? (
      <div>
        <label htmlFor={id} className={labelCls}>Links to post type</label>
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={input}>
          {postTypes.map((t) => (
            <option key={t.slug} value={t.slug}>{t.pluralName}</option>
          ))}
        </select>
      </div>
    ) : NEEDS_LIST.includes(type) ? (
      <div>
        <label htmlFor={id} className={labelCls}>{type === 'repeater' ? 'Column names (comma-separated)' : 'Choices (comma-separated)'}</label>
        <input id={id} type="text" required value={value} onChange={(e) => onChange(e.target.value)} placeholder={type === 'repeater' ? 'label, value' : 'small, medium, large'} className={input} />
      </div>
    ) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Layers className="w-6 h-6 text-blue-400" aria-hidden="true" /> Post Types & Custom Fields
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            A post type is a kind of content (Products, Team Members, Events). Fields are the extra details each item has.
          </p>
        </div>
        <button type="button" onClick={() => setShowNewTypeModal(true)} className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white shrink-0" style={brandStyle(settings.adminColor)}>
          <Plus className="w-4 h-4" aria-hidden="true" /> New Post Type
        </button>
      </div>

      {error && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <nav aria-label="Post types" className="rounded-3xl glass p-4 space-y-2 h-fit">
          <h2 className="text-xs font-semibold text-slate-400 px-2 pb-1">Registered Post Types</h2>
          {postTypes.map((cpt) => {
            const isSelected = activeType?.id === cpt.id;
            const isBuiltin = cpt.slug === 'post' || cpt.slug === 'page';
            return (
              <div key={cpt.id} className={`flex items-center gap-2 p-1 rounded-md border transition ${isSelected ? 'border-slate-600 bg-white shadow-sm' : 'border-slate-800/80 bg-slate-950/40 hover:border-slate-700'}`}>
                <button type="button" aria-current={isSelected ? 'true' : undefined} onClick={() => void openType(cpt)} className="flex-1 min-w-0 text-left p-2">
                  <span className="block text-sm font-semibold text-slate-100 truncate">
                    {cpt.pluralName} {isBuiltin && <span className="text-[11px] font-normal text-slate-400">(built-in)</span>}
                  </span>
                  <span className="block text-xs text-slate-400 font-mono">
                    /{cpt.slug} • {cpt.fields.length} field{cpt.fields.length === 1 ? '' : 's'} • {cpt.postCount ?? 0} item{cpt.postCount === 1 ? '' : 's'}
                  </span>
                </button>
                {!isBuiltin && (
                  <button type="button" onClick={() => void handleDeletePostType(cpt)} className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10" aria-label={`Delete ${cpt.pluralName}`}>
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </nav>

        <div className="lg:col-span-2 space-y-6">
          {activeType && typeDraft && (
            <>
              <section aria-labelledby="type-settings" className="rounded-3xl glass p-6 space-y-4">
                <div>
                  <h2 id="type-settings" className="text-lg font-bold text-slate-100">{activeType.pluralName}: settings</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Public URL: <code className="text-blue-300">/{activeType.slug === 'page' ? 'address-of-the-page' : activeType.slug}</code> • API: <code className="text-blue-300">/api/v1/content/{activeType.slug}</code> (the slug cannot change)
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="type-singular" className={labelCls}>Name of one item</label>
                    <input id="type-singular" type="text" value={typeDraft.singularName} onChange={(e) => setTypeDraft({ ...typeDraft, singularName: e.target.value })} className={input} />
                  </div>
                  <div>
                    <label htmlFor="type-plural" className={labelCls}>Name of many items (menu label)</label>
                    <input id="type-plural" type="text" value={typeDraft.pluralName} onChange={(e) => setTypeDraft({ ...typeDraft, pluralName: e.target.value })} className={input} />
                  </div>
                </div>
                <div>
                  <label htmlFor="type-description" className={labelCls}>Description</label>
                  <input id="type-description" type="text" value={typeDraft.description ?? ''} onChange={(e) => setTypeDraft({ ...typeDraft, description: e.target.value })} className={input} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 items-end">
                  <IconPicker idPrefix="type-icon" value={typeDraft.icon} onChange={(icon) => setTypeDraft({ ...typeDraft, icon })} />
                  <div>
                    <label htmlFor="type-menu-position" className={labelCls}>Menu order</label>
                    <input
                      id="type-menu-position"
                      type="number"
                      min={1}
                      max={1000}
                      value={typeDraft.menuPosition}
                      onChange={(e) => setTypeDraft({ ...typeDraft, menuPosition: Math.min(1000, Math.max(1, Number(e.target.value) || 1)) })}
                      aria-describedby="type-menu-position-help"
                      className={`${input} w-28`}
                    />
                    <p id="type-menu-position-help" className="text-xs text-slate-400 mt-1">Lower comes first.</p>
                  </div>
                </div>
                <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
                  <legend className={labelCls}>Features</legend>
                  {SUPPORTS.map((s) => (
                    <label key={s.key} className="flex items-center gap-2 text-sm text-slate-200">
                      <input type="checkbox" checked={Boolean(typeDraft[s.key])} onChange={(e) => setTypeDraft({ ...typeDraft, [s.key]: e.target.checked })} />
                      {s.label}
                    </label>
                  ))}
                </fieldset>
                <div className="flex justify-end">
                  <button type="button" onClick={handleSaveType} className="px-4 py-2 rounded text-sm font-semibold text-white" style={brandStyle(settings.adminColor)}>
                    Save settings
                  </button>
                </div>
              </section>

              <section aria-labelledby="type-fields" className="rounded-3xl glass p-6">
                <h2 id="type-fields" className="text-lg font-bold text-slate-100 border-b border-slate-800 pb-4 mb-4">Custom fields</h2>
                {activeType.fields.length === 0 ? (
                  <p className="text-sm text-slate-400 py-2">No custom fields yet. Add one below.</p>
                ) : (
                  <ul className="space-y-2">
                    {activeType.fields.map((field, index) => (
                      <li key={field.id} className="p-3.5 rounded-md border border-slate-800 bg-slate-950/60">
                        {editField?.id === field.id ? (
                          <div className="space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                              <div>
                                <label htmlFor={`edit-label-${field.id}`} className={labelCls}>Label</label>
                                <input id={`edit-label-${field.id}`} type="text" value={editField.label} onChange={(e) => setEditField({ ...editField, label: e.target.value })} className={input} />
                              </div>
                              <label className="flex items-center gap-2 text-sm text-slate-200 pb-2">
                                <input type="checkbox" checked={editField.required} onChange={(e) => setEditField({ ...editField, required: e.target.checked })} /> Required
                              </label>
                            </div>
                            {listInput(field.fieldType, editField.list, (v) => setEditField({ ...editField, list: v }), `edit-list-${field.id}`)}
                            <p className="text-xs text-slate-400">The key <code>{field.fieldKey}</code> and type stay fixed so saved values keep working.</p>
                            <div className="flex justify-end gap-2">
                              <button type="button" onClick={() => setEditField(null)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs text-slate-300 hover:bg-slate-800">
                                <X className="w-3.5 h-3.5" aria-hidden="true" /> Cancel
                              </button>
                              <button type="button" onClick={() => saveField(field)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold text-white" style={brandStyle(settings.adminColor)}>
                                <Check className="w-3.5 h-3.5" aria-hidden="true" /> Save field
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-semibold text-slate-100">{field.fieldLabel}</span>
                                <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">{typeLabel(field.fieldType)}</span>
                                {field.isRequired && <span className="text-[11px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">Required</span>}
                              </div>
                              <p className="text-xs text-slate-400 font-mono mt-0.5 truncate">
                                key: {field.fieldKey}
                                {fieldOptions(field).length > 0 && ` • ${field.fieldType === 'relation' ? 'links to' : 'choices'}: ${fieldOptions(field).join(', ')}`}
                              </p>
                            </div>
                            <button type="button" aria-label={`Move field ${field.fieldLabel} up`} disabled={index === 0} onClick={() => moveField(activeType.fields, index, -1)} className={iconBtn}>
                              <ArrowUp className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button type="button" aria-label={`Move field ${field.fieldLabel} down`} disabled={index === activeType.fields.length - 1} onClick={() => moveField(activeType.fields, index, 1)} className={iconBtn}>
                              <ArrowDown className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button type="button" aria-label={`Edit field ${field.fieldLabel}`} onClick={() => setEditField({ id: field.id, label: field.fieldLabel, required: field.isRequired, list: fieldOptions(field).join(', ') })} className={iconBtn}>
                              <Pencil className="w-4 h-4" aria-hidden="true" />
                            </button>
                            <button type="button" onClick={() => void deleteField(field)} className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10" aria-label={`Delete field ${field.fieldLabel}`}>
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <form onSubmit={(e) => void handleAddField(e)} className="rounded-3xl glass p-6 space-y-4">
                <h3 className="text-base font-semibold text-slate-100">Add a field to {activeType.pluralName}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="schema-builder-field-label" className={labelCls}>Field label</label>
                    <input
                      id="schema-builder-field-label"
                      type="text"
                      required
                      value={fieldLabel}
                      onChange={(e) => {
                        setFieldLabel(e.target.value);
                        if (!keyTouched) setFieldKey(toFieldKey(e.target.value));
                      }}
                      placeholder="e.g., Client Name"
                      className={input}
                    />
                  </div>
                  <div>
                    <label htmlFor="schema-builder-field-key-api-key" className={labelCls}>Field key (used in the API and themes)</label>
                    <input
                      id="schema-builder-field-key-api-key"
                      type="text"
                      required
                      pattern="[a-zA-Z][a-zA-Z0-9_]*"
                      value={fieldKey}
                      onChange={(e) => {
                        setKeyTouched(true);
                        setFieldKey(e.target.value);
                      }}
                      placeholder="filled in from the label"
                      className={`${input} font-mono`}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div>
                    <label htmlFor="schema-builder-field-type" className={labelCls}>Field type</label>
                    <select id="schema-builder-field-type" value={fieldType} onChange={(e) => setFieldType(e.target.value as CustomFieldType)} aria-describedby="schema-builder-field-type-help" className={input}>
                      {FIELD_TYPES.map((ft) => (
                        <option key={ft.value} value={ft.value}>{ft.label}</option>
                      ))}
                    </select>
                  </div>
                  <label className="flex items-center gap-2 text-sm text-slate-200 pb-2 cursor-pointer">
                    <input type="checkbox" checked={isRequired} onChange={(e) => setIsRequired(e.target.checked)} />
                    Required field
                  </label>
                </div>
                <p id="schema-builder-field-type-help" className="text-xs text-slate-400 -mt-2">{FIELD_TYPES.find((f) => f.value === fieldType)?.help}</p>
                {listInput(fieldType, fieldType === 'relation' ? relationTarget : listText, fieldType === 'relation' ? setRelationTarget : setListText, 'schema-builder-field-list')}
                <div className="flex justify-end">
                  <button type="submit" disabled={addingField} className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                    {addingField ? 'Adding...' : 'Add Field'}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>

      {showNewTypeModal && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="new-type-title" className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <ModalKeys onClose={() => setShowNewTypeModal(false)} error={error} />
            <div className="flex items-center justify-between mb-4">
              <h2 id="new-type-title" className="text-lg font-bold text-slate-100">New post type</h2>
              <button type="button" aria-label="Close" onClick={() => setShowNewTypeModal(false)} className="text-slate-400 hover:text-slate-50">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={(e) => void handleCreatePostType(e)} className="space-y-4">
              <div>
                <label htmlFor="schema-builder-singular-name" className={labelCls}>Name of one item</label>
                <input
                  id="schema-builder-singular-name"
                  type="text"
                  required
                  value={singularName}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSingularName(v);
                    if (!touched.plural) setPluralName(pluralize(v));
                    if (!touched.slug) setSlug(toSlug(pluralize(v)));
                  }}
                  placeholder="Product"
                  className={input}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="schema-builder-plural-name" className={labelCls}>Name of many</label>
                  <input
                    id="schema-builder-plural-name"
                    type="text"
                    required
                    value={pluralName}
                    onChange={(e) => {
                      setTouched((t) => ({ ...t, plural: true }));
                      setPluralName(e.target.value);
                      if (!touched.slug) setSlug(toSlug(e.target.value));
                    }}
                    placeholder="Products"
                    className={input}
                  />
                </div>
                <div>
                  <label htmlFor="schema-builder-slug-lowercase-hyphens" className={labelCls}>URL slug</label>
                  <input
                    id="schema-builder-slug-lowercase-hyphens"
                    type="text"
                    required
                    pattern="[a-z0-9\-]{2,40}"
                    value={slug}
                    onChange={(e) => {
                      setTouched((t) => ({ ...t, slug: true }));
                      setSlug(e.target.value.toLowerCase());
                    }}
                    placeholder="products"
                    className={`${input} font-mono`}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-400">Items will live at <code className="text-blue-300">/{slug || 'slug'}/item-name</code>. The slug cannot be changed later.</p>
              <div>
                <label htmlFor="schema-builder-description" className={labelCls}>Description (optional)</label>
                <input id="schema-builder-description" type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Things we sell" className={input} />
              </div>
              <IconPicker idPrefix="new-type-icon" value={newIcon} onChange={setNewIcon} />
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNewTypeModal(false)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">
                  Cancel
                </button>
                <button type="submit" disabled={creatingType} className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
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
