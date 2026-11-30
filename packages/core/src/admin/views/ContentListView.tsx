import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useState } from 'react';
import { Edit3, Eye, FileText, Loader2, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { ContentPostItem, CustomPostType, SiteBrandingSettings } from '../types';

interface ContentListViewProps {
  postType: CustomPostType;
  settings: SiteBrandingSettings;
  onCreateNew: () => void;
  onEditItem: (postId: string) => void;
}

export function ContentListView({
  postType,
  settings,
  onCreateNew,
  onEditItem,
}: ContentListViewProps) {
  const [items, setItems] = useState<ContentPostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');

  const loadPosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ status: statusFilter, limit: '50' });
      if (search.trim()) params.set('search', search.trim());

      const res = await fetch(`/api/v1/content/${postType.slug}?${params.toString()}`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: ContentPostItem[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load content.');
      }
      setItems(json.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch items.');
    } finally {
      setLoading(false);
    }
  }, [postType.slug, statusFilter, search]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const getPublicUrl = (item: ContentPostItem): string => {
    return item.postTypeSlug === 'page' ? `/${item.slug}` : `/${item.postTypeSlug}/${item.slug}`;
  };

  const handleTrashOrDelete = async (item: ContentPostItem) => {
    if (item.status !== 'trash') {
      const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'trash' }),
      });
      if (!res.ok) {
        const json = (await res.json()) as { error?: { message: string } };
        setError(json.error?.message ?? 'Failed to move to trash.');
        return;
      }
      await loadPosts();
      return;
    }

    const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const json = (await res.json()) as { error?: { message: string } };
      setError(json.error?.message ?? 'Delete failed.');
      return;
    }
    await loadPosts();
  };

  const handleRestore = async (item: ContentPostItem) => {
    const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'draft' }),
    });
    if (res.ok) {
      await loadPosts();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <FileText className="w-6 h-6 text-blue-400" /> {postType.pluralName}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {postType.description || `Manage all ${postType.pluralName.toLowerCase()}.`}
          </p>
        </div>

        <button
          type="button"
          onClick={onCreateNew}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.primaryColor)}
        >
          <Plus className="w-4 h-4" /> New {postType.singularName}
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${postType.pluralName.toLowerCase()}...`}
            className="w-full pl-10 pr-4 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-100 text-sm"
          />
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3.5 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          <option value="all">All Statuses</option>
          <option value="published">Published</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
          <option value="trash">Trash</option>
        </select>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading {postType.pluralName.toLowerCase()}...
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center">
          <p className="text-slate-300 font-medium">No {postType.pluralName.toLowerCase()} yet.</p>
          <p className="text-xs text-slate-400 mt-1">
            Click &ldquo;New {postType.singularName}&rdquo; to create your first entry.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase text-slate-400 bg-slate-900">
              <tr>
                <th className="px-5 py-3.5">Title</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5">Author</th>
                <th className="px-5 py-3.5">Updated</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-slate-100">{item.title}</p>
                    <p className="text-xs text-slate-400 font-mono">/{item.slug}</p>
                  </td>
                  <td className="px-5 py-3.5">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${
                        item.status === 'published'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-slate-300">{item.author.displayName}</td>
                  <td className="px-5 py-3.5 text-slate-400 text-xs">
                    {new Date(item.updatedAt).toLocaleDateString()}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      {item.status === 'published' && (
                        <a
                          href={getPublicUrl(item)}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10"
                          title={`View ${item.title}`}
                          aria-label={`View ${item.title}`}
                        >
                          <Eye className="w-4 h-4" />
                        </a>
                      )}
                      {item.status === 'trash' && (
                        <button
                          type="button"
                          onClick={() => void handleRestore(item)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10"
                          title={`Restore ${item.title}`}
                          aria-label={`Restore ${item.title}`}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditItem(item.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-400 hover:bg-blue-500/10"
                        title={`Edit ${item.title}`}
                        aria-label={`Edit ${item.title}`}
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTrashOrDelete(item)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        title={
                          item.status === 'trash'
                            ? `Delete permanently`
                            : `Move ${item.title} to Trash`
                        }
                        aria-label={`Delete ${item.title}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
