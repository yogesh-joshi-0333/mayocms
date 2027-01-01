import { confirmDialog } from '../components/Dialog';
import { brandStyle, failureMessage, plainErrorMessage, showOpenedForm } from '../ui';
import { OWN_ORDER, filterTerms, flattenTerms, termCompare, termDescendants, type TermSort } from '../taxonomy-tree';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { FolderTree, Loader2, Pencil, Plus, Tag, Trash2, ChevronDown, ChevronUp } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { BusyButton } from '../components/BusyButton';
import { LoadErrorState } from '../components/EmptyState';
import { NoMatches, SortableHeader, nextSort, type SortDirection } from '../components/AdminList';

interface TermItem {
  id: string;
  taxonomySlug: string;
  name: string;
  slug: string;
  description: string | null;
  parentId: string | null;
  postCount?: number;
  menuOrder?: number;
}

interface TaxonomiesViewProps {
  taxonomySlug: string;
  label?: string;
  settings: SiteBrandingSettings;
}

const inputCls = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const labelCls = 'block text-xs font-medium text-slate-300 mb-1';

export function TaxonomiesView({ taxonomySlug, label, settings }: TaxonomiesViewProps) {
  const isCategory = taxonomySlug === 'category';
  const isCore = isCategory || taxonomySlug === 'post_tag';
  const title = label ?? (isCategory ? 'Categories' : isCore ? 'Tags' : taxonomySlug);
  const singular = isCore ? (isCategory ? 'Category' : 'Tag') : 'Term';

  const [terms, setTerms] = useState<TermItem[]>([]);
  const [hierarchical, setHierarchical] = useState(isCategory);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [parentId, setParentId] = useState('');
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<TermItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editParentId, setEditParentId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');

  const loadTerms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const taxRes = await fetch('/api/v1/taxonomies').catch(() => null);
      const items: TermItem[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const res = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms?limit=500&includeCount=true&page=${page}`);
        if (!res.ok) throw new Error(await failureMessage(res, 'Failed to load terms.'));
        const json = (await res.json()) as { data: { items: TermItem[] }; meta?: { pagination?: { totalPages?: number } } };
        items.push(...json.data.items);
        pages = json.meta?.pagination?.totalPages ?? 1;
      }
      setTerms(items);
      setLoadFailed(false);
      if (taxRes?.ok) {
        const taxJson = (await taxRes.json()) as { data?: { items: Array<{ slug: string; hierarchical: boolean }> } };
        const tax = taxJson.data?.items.find((t) => t.slug === taxonomySlug);
        if (tax) setHierarchical(Boolean(tax.hierarchical));
      }
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load terms.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [taxonomySlug]);

  useEffect(() => { void loadTerms(); }, [loadTerms]);

  const [sort, setSort] = useState<{ field: TermSort; direction: SortDirection }>(OWN_ORDER);
  const visible = useMemo(() => flattenTerms(filterTerms(terms, search), termCompare(sort)), [terms, search, sort]);
  /** Moving a row only makes sense while the list shows the chosen order in full. */
  const canMove = sort.field === 'own' && !search.trim();
  const startEdit = (t: TermItem) => {
    setNotice(null);
    setEditing(t);
    setEditName(t.name);
    setEditSlug(t.slug);
    setEditDescription(t.description ?? '');
    setEditParentId(t.parentId ?? '');
    setMergeTargetId('');
  };
  const parentOptions = useMemo(
    () => flattenTerms(terms).filter(({ term }) => !editing || !termDescendants(terms, editing.id).has(term.id)),
    [terms, editing]
  );

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          slug: slug.trim() || undefined,
          description: description.trim() || undefined,
          parentId: hierarchical && parentId ? parentId : undefined,
        }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Failed to create term.');
      setName(''); setSlug(''); setDescription(''); setParentId('');
      setNotice(`Added "${name}".`);
      await loadTerms();
    } catch (err) {
      setError(plainErrorMessage(err, 'Error creating term.'));
    } finally {
      setSaving(false);
    }
  };

  const [dragId, setDragId] = useState<string | null>(null);
  // Manual order lives inside one parent group; the list arrives in that order.
  const siblingsOf = (term: TermItem) => terms.filter((x) => (x.parentId ?? null) === (term.parentId ?? null));
  const applyOrder = async (group: TermItem[]) => {
    const res = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: group.map((x) => x.id), parentId: group[0]?.parentId ?? null }),
    });
    if (res.ok) { setError(null); await loadTerms(); }
    else setError(await failureMessage(res, 'Failed to change the order.'));
  };
  const moveTerm = async (term: TermItem, delta: number) => {
    const group = siblingsOf(term);
    const at = group.findIndex((x) => x.id === term.id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= group.length) return;
    const next = [...group];
    [next[at], next[to]] = [next[to]!, next[at]!];
    await applyOrder(next);
  };
  const dropTerm = async (target: TermItem) => {
    const dragged = terms.find((x) => x.id === dragId);
    setDragId(null);
    if (!dragged || dragged.id === target.id || (dragged.parentId ?? null) !== (target.parentId ?? null)) return;
    const group = siblingsOf(target).filter((x) => x.id !== dragged.id);
    // Dropped on a row further down it goes under that row, or it could never become the last one.
    const down = siblingsOf(target).findIndex((x) => x.id === dragged.id) < siblingsOf(target).findIndex((x) => x.id === target.id);
    group.splice(group.findIndex((x) => x.id === target.id) + (down ? 1 : 0), 0, dragged);
    await applyOrder(group);
  };

  const handleDelete = async (id: string) => {
    const term = terms.find((x) => x.id === id);
    if (!term) return;
    const used = term.postCount ?? 0;
    const sure = await confirmDialog({
      title: `Delete "${term.name}"?`,
      message: `${used ? `Used by ${used} post${used === 1 ? '' : 's'}; they are not deleted, they lose this ${singular.toLowerCase()}. ` : ''}${hierarchical ? 'Child terms move up one level. ' : ''}This cannot be undone. To keep the posts grouped, merge it into another ${singular.toLowerCase()} instead (Edit).`,
      confirmText: 'Delete',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/taxonomies/terms/${term.id}`, { method: 'DELETE' });
    if (res.ok) {
      setError(null);
      if (editing?.id === term.id) setEditing(null);
      setNotice(`Deleted "${term.name}".`);
      await loadTerms();
    } else setError(await failureMessage(res, 'Failed to delete the term.'));
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true); setError(null);
    try {
      const res = await fetch(`/api/v1/taxonomies/terms/${editing.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName, slug: editSlug, description: editDescription.trim() || null, ...(hierarchical ? { parentId: editParentId || null } : {}) }),
      });
      if (!res.ok) throw new Error(await failureMessage(res, 'Failed to save term.'));
      setEditing(null); setNotice(`Saved "${editName}".`);
      await loadTerms();
    } catch (err) { setError(plainErrorMessage(err, 'Error saving term.')); }
    finally { setSaving(false); }
  };
  const handleMerge = async () => {
    if (!editing || !mergeTargetId) return;
    const target = terms.find((t) => t.id === mergeTargetId);
    const sure = await confirmDialog({ title: `Merge "${editing.name}" into "${target?.name ?? 'the chosen term'}"?`, message: 'Posts move to the other term and this one is deleted. This cannot be undone.', confirmText: 'Merge', danger: true });
    if (!sure) return;
    const res = await fetch(`/api/v1/taxonomies/terms/${editing.id}/merge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetId: mergeTargetId }) });
    if (res.ok) { setEditing(null); setMergeTargetId(''); setNotice(`Merged "${editing.name}" into "${target?.name}".`); await loadTerms(); }
    else setError(await failureMessage(res, 'Failed to merge terms.'));
  };

  const parentSelect = (id: string, value: string, onChange: (v: string) => void) => (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls}>
      <option value="">No parent (top level)</option>
      {parentOptions.map(({ term, depth }) => (
        <option key={term.id} value={term.id}>{`${'— '.repeat(depth)}${term.name}`}</option>
      ))}
    </select>
  );

  const handlePruneUnused = async () => {
    const preview = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms/prune-unused`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!preview.ok) { setError(await failureMessage(preview, 'Failed to check unused terms.')); return; }
    const json = (await preview.json()) as { data: { terms: Array<{ name: string }> } };
    const unused = json.data.terms;
    if (unused.length === 0) { setError(null); setNotice(`Nothing to delete: every ${singular.toLowerCase()} is used by a post.`); return; }
    const sure = await confirmDialog({
      title: `Delete ${unused.length} unused ${unused.length === 1 ? 'term' : 'terms'}?`,
      message: `Attached to no post: ${unused.map((t) => t.name).join(', ')}. Child terms move up one level. This cannot be undone.`,
      confirmText: 'Delete unused',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms/prune-unused`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: true }),
    });
    if (res.ok) { setError(null); setNotice(`Deleted ${unused.length} unused.`); await loadTerms(); }
    else setError(await failureMessage(res, 'Failed to delete unused terms.'));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          {isCategory ? <FolderTree className="w-6 h-6 text-blue-400" /> : <Tag className="w-6 h-6 text-blue-400" />}
          {title}
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Organize your posts with {title.toLowerCase()}. Drag a row, or use the arrows, to set the order they show in.
          {isCore && (
            <>
              {' '}Public archive URL: <code className="text-slate-300">/{isCategory ? 'category' : 'tag'}/:slug</code>
            </>
          )}
        </p>
      </div>

      <BusyButton
        type="button"
        onClick={() => handlePruneUnused()}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
      >
        <Trash2 className="w-4 h-4" /> Delete unused {title.toLowerCase()}
      </BusyButton>

      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}
      {error && !(loadFailed && terms.length === 0) && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-6 h-fit">
          {!editing && <form onSubmit={(e) => void handleCreate(e)} className="rounded-3xl glass p-5 space-y-4">
            <h2 className="text-base font-bold text-slate-100">Add New {singular}</h2>
            <div>
              <label htmlFor="taxonomies-name" className={labelCls}>Name</label>
              <input id="taxonomies-name" type="text" required value={name} onChange={(e) => setName(e.target.value)}
                placeholder={isCategory ? 'Tutorials' : 'astro'} className={inputCls} />
            </div>
            <div>
              <label htmlFor="taxonomies-slug-optional" className={labelCls}>Slug (optional)</label>
              <input id="taxonomies-slug-optional" type="text" value={slug} onChange={(e) => setSlug(e.target.value)}
                placeholder="auto-generated" className={`${inputCls} font-mono`} />
            </div>
            {hierarchical && (
              <div>
                <label htmlFor="taxonomies-parent" className={labelCls}>Parent</label>
                {parentSelect('taxonomies-parent', parentId, setParentId)}
              </div>
            )}
            <div>
              <label htmlFor="taxonomies-description" className={labelCls}>Description</label>
              <textarea id="taxonomies-description" rows={2} value={description}
                onChange={(e) => setDescription(e.target.value)} className={inputCls} />
            </div>
            <button type="submit" disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
              style={brandStyle(settings.adminColor)}>
              <Plus className="w-4 h-4" />
              <span>{saving ? 'Adding...' : `Add ${singular}`}</span>
            </button>
          </form>}

          {editing && (
            <form key={editing.id} ref={showOpenedForm} onSubmit={(e) => void handleSaveEdit(e)} className="rounded-3xl glass p-5 space-y-4 scroll-mt-24">
              <h2 className="text-base font-bold text-slate-100">Edit {singular}</h2>
              <div>
                <label htmlFor="taxonomies-edit-name" className={labelCls}>Name</label>
                <input id="taxonomies-edit-name" type="text" required value={editName}
                  onChange={(e) => setEditName(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label htmlFor="taxonomies-edit-slug" className={labelCls}>Slug</label>
                <input id="taxonomies-edit-slug" type="text" required value={editSlug}
                  onChange={(e) => setEditSlug(e.target.value)} className={`${inputCls} font-mono`} />
                <p className="text-xs text-slate-500 mt-1">Changing the slug changes its archive address.</p>
              </div>
              {hierarchical && (
                <div>
                  <label htmlFor="taxonomies-edit-parent" className={labelCls}>Parent</label>
                  {parentSelect('taxonomies-edit-parent', editParentId, setEditParentId)}
                </div>
              )}
              <div>
                <label htmlFor="taxonomies-edit-description" className={labelCls}>Description</label>
                <textarea id="taxonomies-edit-description" rows={2} value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)} className={inputCls} />
              </div>
              <div className="flex gap-2">
                <button type="submit" disabled={saving}
                  className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.adminColor)}>Save</button>
                <button type="button" onClick={() => setEditing(null)}
                  className="px-4 py-2 rounded text-sm border border-slate-700 text-slate-200 hover:bg-slate-800">Cancel</button>
              </div>
              <div className="border-t border-slate-800 pt-4 space-y-2">
                <label htmlFor="taxonomies-merge-target" className={labelCls}>Merge into another {singular.toLowerCase()}</label>
                <select id="taxonomies-merge-target" value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)} className={inputCls}>
                  <option value="">Choose…</option>
                  {terms.filter((t) => t.id !== editing.id).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                <button type="button" disabled={!mergeTargetId} onClick={() => void handleMerge()}
                  className="px-3 py-1.5 rounded text-sm border border-amber-500/50 text-amber-300 hover:bg-amber-500/10 disabled:opacity-50">
                  Merge and delete "{editing.name}"
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="lg:col-span-2 space-y-3 h-fit">
          <div>
            <label htmlFor="taxonomies-search" className={labelCls}>Search {title.toLowerCase()}</label>
            <input id="taxonomies-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Name or slug" className={inputCls} />
          </div>
          <div className="rounded-3xl glass overflow-x-auto">
            {loading && terms.length === 0 ? (
              <div className="flex items-center justify-center py-12 text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading...
              </div>
            ) : loadFailed && terms.length === 0 ? (
              <LoadErrorState what={title.toLowerCase()} detail={error} onRetry={() => void loadTerms()} />
            ) : visible.length === 0 && search ? (
              <NoMatches onClear={() => setSearch('')} />
            ) : visible.length === 0 ? (
              <p className="p-6 text-sm text-slate-400">No {title.toLowerCase()} yet. Add the first one with the form.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
                  <tr>
                    <SortableHeader field="name" label="Name" sort={sort} onSort={(field) => setSort(nextSort(sort, field, OWN_ORDER))} className="!px-5" />
                    <SortableHeader field="slug" label="Slug" sort={sort} onSort={(field) => setSort(nextSort(sort, field, OWN_ORDER))} className="!px-5" />
                    <th className="px-5 py-3 hidden sm:table-cell">Description</th>
                    <SortableHeader field="posts" label="Posts" sort={sort} onSort={(field) => setSort(nextSort(sort, field, OWN_ORDER))} className="!px-5 text-right" />
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                {visible.map(({ term: t, depth }) => (
                  <tr key={t.id} className="hover:bg-slate-800/30" draggable={canMove}
                    onDragStart={() => setDragId(t.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => void dropTerm(t)}>
                    <td className="px-5 py-3 font-medium text-slate-100" style={depth ? { paddingLeft: `${1.25 + depth}rem` } : undefined}>{depth > 0 && <span aria-hidden="true" className="text-slate-500">— </span>}{t.name}</td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-400">{t.slug}</td>
                    <td className="px-5 py-3 text-xs text-slate-400 hidden sm:table-cell">{t.description || '—'}</td>
                    <td className="px-5 py-3 text-right text-slate-300">{t.postCount ?? 0}</td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <button type="button" onClick={() => startEdit(t)}
                        className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        aria-label={`Edit ${t.name}`}>
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => void moveTerm(t, -1)}
                        disabled={!canMove || siblingsOf(t)[0]?.id === t.id}
                        className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30"
                        aria-label={`Move ${t.name} up`}>
                        <ChevronUp className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => void moveTerm(t, 1)}
                        disabled={!canMove || siblingsOf(t)[siblingsOf(t).length - 1]?.id === t.id}
                        className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30"
                        aria-label={`Move ${t.name} down`}>
                        <ChevronDown className="w-4 h-4" />
                      </button>
                      <BusyButton
                        type="button"
                        onClick={() => handleDelete(t.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        aria-label={`Delete ${t.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </BusyButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
    </div>
  );
}
