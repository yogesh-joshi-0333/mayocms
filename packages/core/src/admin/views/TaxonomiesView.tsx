import { confirmDialog } from '../components/Dialog';
import { brandStyle, failureMessage } from '../ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { FolderTree, Loader2, Plus, Tag, Trash2 } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface TermItem {
  id: string;
  taxonomySlug: string;
  name: string;
  slug: string;
  description: string | null;
}

interface TaxonomiesViewProps {
  /** 'category', 'post_tag' or a plugin taxonomy. */
  taxonomySlug: string;
  /** Screen title for plugin taxonomies (their admin menu label). */
  label?: string;
  settings: SiteBrandingSettings;
}

export function TaxonomiesView({ taxonomySlug, label, settings }: TaxonomiesViewProps) {
  const isCategory = taxonomySlug === 'category';
  const isCore = isCategory || taxonomySlug === 'post_tag';
  const title = label ?? (isCategory ? 'Categories' : isCore ? 'Tags' : taxonomySlug);

  const [terms, setTerms] = useState<TermItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const loadTerms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/taxonomies/${taxonomySlug}/terms`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: TermItem[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load terms.');
      }
      setTerms(json.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load terms.');
    } finally {
      setLoading(false);
    }
  }, [taxonomySlug]);

  useEffect(() => {
    void loadTerms();
  }, [loadTerms]);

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
        }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to create term.');
      }
      setName('');
      setSlug('');
      setDescription('');
      await loadTerms();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creating term.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const term = terms.find((x) => x.id === id);
    const label = term?.name ?? 'this item';
    const sure = await confirmDialog({
      title: `Delete "${label}"?`,
      message: `${isCategory ? 'Posts in this category are not deleted; they lose the category.' : 'Posts with this tag are not deleted; they lose the tag.'} This cannot be undone.`,
      confirmText: 'Delete',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/taxonomies/terms/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setError(null);
      await loadTerms();
    } else setError(await failureMessage(res, 'Failed to delete the term.'));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          {isCategory ? (
            <FolderTree className="w-6 h-6 text-blue-400" />
          ) : (
            <Tag className="w-6 h-6 text-blue-400" />
          )}
          {title}
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Organize your posts with {title.toLowerCase()}.
          {isCore && (
            <>
              {' '}Public archive URL: <code className="text-slate-300">/{isCategory ? 'category' : 'tag'}/:slug</code>
            </>
          )}
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-3xl glass p-5 space-y-4 h-fit"
        >
          <h2 className="text-base font-bold text-slate-100">
            Add New {isCore ? (isCategory ? 'Category' : 'Tag') : 'Term'}
          </h2>
          <div>
            <label htmlFor="taxonomies-name" className="block text-xs font-medium text-slate-300 mb-1">Name</label>
            <input id="taxonomies-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isCategory ? 'Tutorials' : 'astro'}
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
          </div>
          <div>
            <label htmlFor="taxonomies-slug-optional" className="block text-xs font-medium text-slate-300 mb-1">
              Slug (optional)
            </label>
            <input id="taxonomies-slug-optional"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="auto-generated"
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
            />
          </div>
          <div>
            <label htmlFor="taxonomies-description" className="block text-xs font-medium text-slate-300 mb-1">Description</label>
            <textarea id="taxonomies-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            <Plus className="w-4 h-4" />
            <span>{saving ? 'Adding...' : `Add ${isCore ? (isCategory ? 'Category' : 'Tag') : 'Term'}`}</span>
          </button>
        </form>

        <div className="lg:col-span-2 rounded-3xl glass overflow-x-auto h-fit">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin mr-2" /> Loading...
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
                <tr>
                  <th className="px-5 py-3">Name</th>
                  <th className="px-5 py-3">Slug</th>
                  <th className="px-5 py-3 hidden sm:table-cell">Description</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {terms.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-slate-400">
                      Nothing here yet. Use the form to add the first one.
                    </td>
                  </tr>
                )}
                {terms.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-800/30">
                    <td className="px-5 py-3 font-medium text-slate-100">{t.name}</td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-400">{t.slug}</td>
                    <td className="px-5 py-3 text-xs text-slate-400 hidden sm:table-cell">{t.description || '—'}</td>
                    <td className="px-5 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDelete(t.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        aria-label={`Delete ${t.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
