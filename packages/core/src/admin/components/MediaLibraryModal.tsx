import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { confirmDialog, promptDialog } from './Dialog';
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, FolderPlus, Image as ImageIcon, Loader2, Search, Trash2, Upload, X } from 'lucide-react';
import type { MediaAsset, SiteBrandingSettings } from '../types';
import { bulkMediaRequest, fetchMediaPage } from '../media-api';
import { createUploadItem, markUpload, mergeUploadQueue, nextQueued, uploadSummary, type UploadItem } from '../upload-queue';
import { BusyButton } from './BusyButton';
import { ModalKeys } from './ModalKeys';
import { LoadErrorState } from './EmptyState';
import { adminDateTime } from '../admin-dates';
import { PageSizeSelect, type AdminPageSize } from './AdminList';

interface MediaManagerProps {
  settings: SiteBrandingSettings;
  selectable?: boolean;
  onSelect?: (asset: MediaAsset) => void;
  /** Search word the library opens with (a command palette link). */
  initialSearch?: string;
}

/** Saves fields of one media asset. Returns the updated asset, or a message for the screen. */
export async function patchMediaAsset(
  id: string,
  body: Record<string, unknown>,
  fallback: string,
): Promise<{ asset: MediaAsset } | { error: string }> {
  try {
    const res = await fetch(`/api/v1/media/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { error: await failureMessage(res, fallback) };
    const json = (await res.json()) as { success?: boolean; data?: { asset?: MediaAsset } };
    if (json.success && json.data?.asset) return { asset: json.data.asset };
  } catch {
    // Network error or a body that is not JSON: use the fallback message.
  }
  return { error: fallback };
}

/** Moves one media asset to the trash (or, with permanent, deletes a trashed file forever). Returns null on success, otherwise a message for the screen. */
export async function deleteMediaAsset(id: string, permanent = false): Promise<string | null> {
  const fallback = permanent ? 'Failed to delete the file forever.' : 'Failed to move the file to the trash.';
  try {
    const res = await fetch(`/api/v1/media/${id}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' });
    return res.ok ? null : await failureMessage(res, fallback);
  } catch {
    return fallback;
  }
}

/** Restores one trashed media asset. Returns null on success, otherwise a message for the screen. */
export async function restoreMediaAsset(id: string): Promise<string | null> {
  const fallback = 'Failed to restore the file.';
  try {
    const res = await fetch(`/api/v1/media/${id}/restore`, { method: 'POST' });
    return res.ok ? null : await failureMessage(res, fallback);
  } catch {
    return fallback;
  }
}

export function MediaManager({ settings, selectable = false, onSelect, initialSearch = '' }: MediaManagerProps) {
  const [items, setItems] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState(initialSearch);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MediaAsset | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const [captionDraft, setCaptionDraft] = useState('');
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [trashOnly, setTrashOnly] = useState(false);
  const [savingAlt, setSavingAlt] = useState(false);
  /** What was just saved for one file; shown only while that file is open. */
  const [saved, setSaved] = useState<{ id: string; text: string } | null>(null);
  const [focalDraft, setFocalDraft] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [cropRatio, setCropRatio] = useState<'free' | '1:1' | '4:3' | '16:9'>('1:1');
  const [cropping, setCropping] = useState(false);
  const [bulkIds, setBulkIds] = useState<string[]>([]);
  const [bulkAlt, setBulkAlt] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [usage, setUsage] = useState<Array<{ kind: string; label: string }> | null>(null);
  const [folders, setFolders] = useState<Array<{ id: string; name: string; parentId: string | null; fileCount: number }>>([]);
  /** '' = every file, 'root' = files in no folder, otherwise a folder id. */
  const [folder, setFolder] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState('');
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  /** The list itself could not be loaded: then "no files" would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** Upload queue (task 64): one file at a time, progress, cancel, retry. */
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const queueRef = useRef<UploadItem[]>([]);
  const queueFiles = useRef(new Map<string, File>());
  const queueRunning = useRef(false);
  const activeXhr = useRef<XMLHttpRequest | null>(null);
  const setQueueBoth = (items: UploadItem[]) => { queueRef.current = items; setQueue(items); };

  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRef = useRef(1);

  const loadMedia = useCallback(async () => {
    setLoading(true);
    setError(null);
    pageRef.current = 1;
    try {
      const result = await fetchMediaPage<MediaAsset>(fetch, { search, folder, page: 1, unused: unusedOnly, trashed: trashOnly, type, sort, limit: perPage });
      setItems(result.items);
      setLoadFailed(false);
      setHasMore(result.hasMore);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load media.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [search, folder, unusedOnly, trashOnly, type, sort, perPage]);

  /** The next page is added below the files already shown. */
  const loadMore = async () => {
    setLoadingMore(true);
    setError(null);
    try {
      const result = await fetchMediaPage<MediaAsset>(fetch, { search, folder, page: pageRef.current + 1, unused: unusedOnly, trashed: trashOnly, type, sort, limit: perPage });
      pageRef.current += 1;
      setItems((prev) => [...prev, ...result.items.filter((n) => !prev.some((p) => p.id === n.id))]);
      setHasMore(result.hasMore);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load more files.'));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadMedia();
  }, [loadMedia]);

  useEffect(() => {
    if (!selected) { setUsage(null); return; }
    let stopped = false;
    setUsage(null);
    void fetch(`/api/v1/media/${selected.id}/usage`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as { data?: { referrers: Array<{ kind: string; label: string }> } } | null;
        if (!stopped && res.ok && json?.data) setUsage(json.data.referrers);
      })
      .catch(() => undefined);
    return () => { stopped = true; };
  }, [selected?.id]);

  const loadFolders = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/media/folders');
      const json = (await res.json()) as { success: boolean; data?: { folders: typeof folders } };
      if (res.ok && json.success && json.data) setFolders(json.data.folders);
    } catch {
      // The library still works without the folder list.
    }
  }, []);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  /** "Parent / Child" labels, so nested folders read as a path in the dropdown. */
  const folderLabel = (id: string): string => {
    const f = folders.find((x) => x.id === id);
    if (!f) return '';
    return f.parentId && f.parentId !== id ? `${folderLabel(f.parentId)} / ${f.name}` : f.name;
  };

  const createFolder = async () => {
    const name = await promptDialog({ title: 'New folder', label: 'Folder name', confirmText: 'Create' });
    if (!name?.trim()) return;
    const parentId = folder && folder !== 'root' ? folder : null;
    const res = await fetch('/api/v1/media/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parentId }) });
    const json = (await res.json()) as { success: boolean; data?: { folder: { id: string } }; error?: { message: string } };
    if (!res.ok || !json.success || !json.data) {
      setError(json.error?.message ?? 'Could not create the folder.');
      return;
    }
    await loadFolders();
    setFolder(json.data.folder.id);
  };

  const deleteFolder = async () => {
    if (!folder || folder === 'root') return;
    if (!(await confirmDialog({ title: 'Delete this folder?', message: 'Its files and subfolders move up one level. No file is deleted.', confirmText: 'Delete folder', danger: true }))) return;
    const res = await fetch(`/api/v1/media/folders/${folder}`, { method: 'DELETE' });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not delete the folder.'));
      return;
    }
    setFolder('');
    await loadFolders();
  };

  const moveBulk = async (target: string) => {
    if (bulkIds.length === 0 || !target) return;
    setBulkBusy(true);
    try {
      const res = await fetch('/api/v1/media/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: bulkIds, folderId: target === 'root' ? null : target }) });
      if (res.ok) {
        setBulkIds([]);
        await Promise.all([loadMedia(), loadFolders()]);
      } else {
        setError(await failureMessage(res, 'Could not move the files.'));
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const uploadOne = (item: UploadItem, file: File): Promise<void> => new Promise((resolve) => {
    const form = new FormData();
    form.append('file', file);
    if (folder && folder !== 'root') form.append('folderId', folder);
    const xhr = new XMLHttpRequest();
    activeXhr.current = xhr;
    xhr.open('POST', '/api/v1/media/upload');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        setQueueBoth(markUpload(queueRef.current, item.id, { status: 'uploading', progress: Math.round((e.loaded / e.total) * 100) }));
      }
    };
    xhr.onload = () => {
      activeXhr.current = null;
      let json: { success?: boolean; data?: MediaAsset; error?: { message?: string } } = {};
      try { json = JSON.parse(xhr.responseText) as typeof json; } catch { /* handled below */ }
      if (xhr.status >= 200 && xhr.status < 300 && json.success && json.data) {
        setQueueBoth(markUpload(queueRef.current, item.id, { status: 'done', progress: 100, error: undefined }));
        setSelected(json.data);
        setAltDraft(json.data.altText ?? '');
        setCaptionDraft(json.data.caption ?? '');
      } else {
        setQueueBoth(markUpload(queueRef.current, item.id, {
          status: 'failed', error: json.error?.message ?? `Failed to upload ${file.name}`,
        }));
      }
      resolve();
    };
    xhr.onerror = () => {
      activeXhr.current = null;
      setQueueBoth(markUpload(queueRef.current, item.id, { status: 'failed', error: 'Could not reach the site. Check your connection and retry.' }));
      resolve();
    };
    xhr.onabort = () => {
      activeXhr.current = null;
      setQueueBoth(markUpload(queueRef.current, item.id, { status: 'cancelled', error: 'Cancelled.' }));
      resolve();
    };
    xhr.send(form);
  });

  const processQueue = async () => {
    if (queueRunning.current) return;
    queueRunning.current = true;
    setUploading(true);
    try {
      for (;;) {
        const next = nextQueued(queueRef.current);
        if (!next) break;
        const file = queueFiles.current.get(next.id);
        if (!file) {
          setQueueBoth(markUpload(queueRef.current, next.id, { status: 'failed', error: 'The file is no longer available. Choose it again.' }));
          continue;
        }
        setQueueBoth(markUpload(queueRef.current, next.id, { status: 'uploading', progress: 0 }));
        await uploadOne(next, file);
      }
      await Promise.all([loadMedia(), loadFolders()]);
    } finally {
      queueRunning.current = false;
      setUploading(false);
    }
  };

  const uploadFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    const added = Array.from(files).map((file, i) => {
      const id = `${Date.now()}-${i}-${file.name}`;
      queueFiles.current.set(id, file);
      return createUploadItem(id, file.name, file.size);
    });
    for (const q of queueRef.current) if (q.status === 'done') queueFiles.current.delete(q.id);
    setQueueBoth(mergeUploadQueue(queueRef.current, added));
    void processQueue();
  };

  const cancelUpload = (id: string) => {
    const item = queueRef.current.find((q) => q.id === id);
    if (!item) return;
    if (item.status === 'uploading') activeXhr.current?.abort();
    else if (item.status === 'queued') setQueueBoth(markUpload(queueRef.current, id, { status: 'cancelled', error: 'Cancelled.' }));
  };

  const retryUpload = (id: string) => {
    setQueueBoth(markUpload(queueRef.current, id, { status: 'queued', progress: 0, error: undefined }));
    void processQueue();
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    uploadFiles(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    uploadFiles(e.dataTransfer.files);
  };

  const handleSaveAlt = async () => {
    if (!selected) return;
    setSavingAlt(true);
    setError(null);
    try {
      const result = await patchMediaAsset(selected.id, { altText: altDraft }, 'Failed to save the alt text.');
      if ('error' in result) {
        setError(result.error);
        return;
      }
      setSelected(result.asset);
      setSaved({ id: result.asset.id, text: 'Alt text saved.' });
      await loadMedia();
    } finally {
      setSavingAlt(false);
    }
  };

  const handleSaveCaption = async () => {
    if (!selected) return;
    setError(null);
    const result = await patchMediaAsset(selected.id, { caption: captionDraft }, 'Failed to save the caption.');
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setSelected(result.asset);
    setSaved({ id: result.asset.id, text: 'Caption saved.' });
    await loadMedia();
  };

  const handleDecorative = async (decorative: boolean) => {
    if (!selected) return;
    setError(null);
    const result = await patchMediaAsset(selected.id, { decorative }, 'Failed to update the picture.');
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setSelected(result.asset);
    setAltDraft(result.asset.altText ?? '');
    setCaptionDraft(result.asset.caption ?? '');
    await loadMedia();
  };

  const handleDelete = async (id: string) => {
    const asset = selected?.id === id ? selected : items.find((m) => m.id === id);
    const usedIn = selected?.id === id && usage && usage.length > 0
      ? ` It is used in: ${usage.slice(0, 5).map((u) => u.label).join(', ')}${usage.length > 5 ? ` and ${usage.length - 5} more` : ''}.`
      : '';
    const sure = await confirmDialog(trashOnly
      ? {
          title: `Delete "${asset?.originalName ?? 'this file'}" forever?`,
          message: `The file and its copies are removed for good. This cannot be undone.${usedIn}`,
          confirmText: 'Delete forever',
          danger: true,
        }
      : {
          title: `Move "${asset?.originalName ?? 'this file'}" to the trash?`,
          message: `It leaves the media library, but you can restore it from the trash. Files in the trash are deleted for good after the trash retention period.${usedIn}`,
          confirmText: 'Move to trash',
          danger: true,
        });
    if (!sure) return;
    setError(null);
    const failure = await deleteMediaAsset(id, trashOnly);
    if (failure) {
      setError(failure);
      return;
    }
    if (selected?.id === id) setSelected(null);
    setBulkIds((prev) => prev.filter((x) => x !== id));
    await loadMedia();
  };

  const handleRestore = async (id: string) => {
    setError(null);
    const failure = await restoreMediaAsset(id);
    if (failure) {
      setError(failure);
      return;
    }
    if (selected?.id === id) setSelected(null);
    setBulkIds((prev) => prev.filter((x) => x !== id));
    await loadMedia();
  };

  const handleSaveFocalPoint = async (fp: { x: number; y: number }) => {
    if (!selected) return;
    setFocalDraft(fp);
    setError(null);
    const result = await patchMediaAsset(selected.id, { focalPoint: fp }, 'Failed to save the focal point.');
    if ('error' in result) {
      setError(result.error);
      return;
    }
    setSelected(result.asset);
    setSaved({ id: result.asset.id, text: 'Focal point saved.' });
    await loadMedia();
  };

  const handleCropCopy = async () => {
    if (!selected) return;
    setCropping(true);
    setError(null);
    try {
      const w = selected.width ?? 100;
      const h = selected.height ?? 100;
      let width = 0.8;
      let height = 0.8;
      if (cropRatio !== 'free') {
        const [rw, rh] = cropRatio.split(':').map(Number);
        const targetAspect = (rw ?? 1) / (rh ?? 1);
        const imgAspect = w / h;
        if (imgAspect > targetAspect) {
          height = 0.9;
          width = Math.min(1, (height * h * targetAspect) / w);
        } else {
          width = 0.9;
          height = Math.min(1, (width * w) / (h * targetAspect));
        }
      }
      const x = Math.max(0, Math.min(1 - width, focalDraft.x - width / 2));
      const y = Math.max(0, Math.min(1 - height, focalDraft.y - height / 2));
      const res = await fetch(`/api/v1/media/${selected.id}/crop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x, y, width, height }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { asset: MediaAsset };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Crop failed.');
      }
      setSelected(json.data.asset);
      setAltDraft(json.data.asset.altText ?? '');
      setCaptionDraft(json.data.asset.caption ?? '');
      setSaved({ id: json.data.asset.id, text: 'Saved as a new copy, open here now. The original is unchanged.' });
      await loadMedia();
    } catch (err) {
      setError(plainErrorMessage(err, 'Failed to crop image.'));
    } finally {
      setCropping(false);
    }
  };

  const handleTransformCopy = async (body: { rotate?: number; flipHorizontal?: boolean; flipVertical?: boolean }) => {
    if (!selected) return;
    setCropping(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/media/${selected.id}/transform`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { success: boolean; data?: { asset: MediaAsset }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Could not edit this picture.');
      setSelected(json.data.asset);
      setAltDraft(json.data.asset.altText ?? '');
      setCaptionDraft(json.data.asset.caption ?? '');
      setSaved({ id: json.data.asset.id, text: 'Saved as a new copy, open here now. The original is unchanged.' });
      await loadMedia();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not edit this picture.'));
    } finally {
      setCropping(false);
    }
  };

  const handleBulkAlt = async () => {
    if (bulkIds.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const failure = await bulkMediaRequest(fetch, '/api/v1/media/bulk-alt', { ids: bulkIds, altText: bulkAlt });
      if (failure) {
        setError(failure);
        return;
      }
      setBulkAlt('');
      await loadMedia();
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDelete = async () => {
    if (bulkIds.length === 0) return;
    const sure = await confirmDialog(trashOnly
      ? { title: `Delete ${bulkIds.length} media files forever?`, message: 'The files and their copies are removed for good. This cannot be undone.', confirmText: 'Delete forever', danger: true }
      : { title: `Move ${bulkIds.length} media files to the trash?`, message: 'They leave the media library, but you can restore them from the trash.', confirmText: 'Move to trash', danger: true });
    if (!sure) return;
    setBulkBusy(true);
    setError(null);
    try {
      const failure = await bulkMediaRequest(fetch, '/api/v1/media/bulk-delete', { ids: bulkIds, ...(trashOnly ? { permanent: true } : {}) });
      if (failure) {
        setError(failure);
        return;
      }
      if (selected && bulkIds.includes(selected.id)) setSelected(null);
      setBulkIds([]);
      await loadMedia();
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkRestore = async () => {
    if (bulkIds.length === 0) return;
    setBulkBusy(true);
    setError(null);
    try {
      const failure = await bulkMediaRequest(fetch, '/api/v1/media/bulk-restore', { ids: bulkIds });
      if (failure) {
        setError(failure);
        return;
      }
      if (selected && bulkIds.includes(selected.id)) setSelected(null);
      setBulkIds([]);
      await loadMedia();
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Upload Dropzone & Search */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" aria-hidden="true" />
          <input
            type="text"
            aria-label="Search media"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search media by filename or ALT text..."
            className="w-full pl-10 pr-4 py-2 rounded bg-slate-950 border border-slate-800 text-slate-100 text-sm"
          />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/svg+xml,.svg,application/pdf,audio/mpeg,audio/mp4,.mp3,.m4a,video/mp4,video/webm,.mp4,.webm"
          onChange={handleFileChange}
          className="hidden"
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          style={brandStyle(settings.adminColor)}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Processing WebP...' : 'Upload Media'}</span>
        </button>
      </div>

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
        className="border-2 border-dashed border-slate-800 hover:border-slate-700 rounded-md p-4 text-center text-xs text-slate-400 bg-slate-900/40"
      >
        Drag and drop images (JPEG, PNG, WebP, GIF, AVIF) or PDFs here — images are automatically converted to responsive WebP variants.
      </div>

      {queue.length > 0 && (
        <div className="rounded-md border border-slate-800 bg-slate-900/40 p-3 space-y-2" aria-label="Upload queue">
          <p role="status" className="text-xs text-slate-300">{uploadSummary(queue)}</p>
          <ul className="space-y-1.5">
            {queue.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {(item.status === 'uploading' || item.status === 'queued') && (
                  <>
                    <progress value={item.progress} max={100} aria-label={`Upload progress for ${item.name}`} className="w-28" />
                    <span>{item.status === 'queued' ? 'Waiting' : `${item.progress}%`}</span>
                    <button type="button" onClick={() => cancelUpload(item.id)} className="underline">Cancel upload</button>
                  </>
                )}
                {item.status === 'done' && <span className="text-emerald-400">Uploaded</span>}
                {(item.status === 'failed' || item.status === 'cancelled') && (
                  <>
                    <span className="text-red-300">{item.error ?? 'Failed.'}</span>
                    <button type="button" onClick={() => retryUpload(item.id)} className="underline">Retry</button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {!uploading && (
            <button type="button" onClick={() => setQueueBoth([])} className="text-xs underline text-slate-400">Clear finished uploads</button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          <input type="checkbox" checked={unusedOnly} disabled={trashOnly} onChange={(e) => { setUnusedOnly(e.target.checked); setBulkIds([]); }} />
          Only unused files
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-300">
          <input type="checkbox" checked={trashOnly} onChange={(e) => { setTrashOnly(e.target.checked); setBulkIds([]); setSelected(null); }} />
          Trash
        </label>
        <label htmlFor="media-folder" className="text-xs font-medium text-slate-300">Folder</label>
        <select
          id="media-folder"
          value={folder}
          onChange={(e) => { setFolder(e.target.value); setBulkIds([]); }}
          className="px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
        >
          <option value="">All files</option>
          <option value="root">Not in a folder</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>{folderLabel(f.id)} ({f.fileCount})</option>
          ))}
        </select>
        <select aria-label="Filter by file type" value={type} onChange={(e) => { setType(e.target.value); setBulkIds([]); }} className="px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs">
          <option value="">All types</option>
          <option value="image">Images</option>
          <option value="pdf">PDFs</option>
          <option value="audio">Audio</option>
        </select>
        <select aria-label="Sort files" value={sort} onChange={(e) => { setSort(e.target.value); setBulkIds([]); }} className="px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs">
          <option value="">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Name, A to Z</option>
          <option value="size">Largest first</option>
        </select>
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); setBulkIds([]); }} label="Files per page" />
        <BusyButton type="button" onClick={() => createFolder()} className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100">
          <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" /> New folder
        </BusyButton>
        {folder && folder !== 'root' && (
          <BusyButton type="button" onClick={() => deleteFolder()} className="px-3 py-1.5 rounded bg-red-600/20 hover:bg-red-600/30 text-xs text-red-300">
            Delete folder
          </BusyButton>
        )}
      </div>

      {error && !(loadFailed && items.length === 0) && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Grid */}
        <div className="lg:col-span-2">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading assets...
            </div>
          ) : loadFailed && items.length === 0 ? (
            <LoadErrorState what="files" detail={error} onRetry={() => void loadMedia()} />
          ) : items.length === 0 ? (
            <div className="rounded-md border border-slate-800 bg-slate-900/50 p-10 text-center text-slate-400 text-sm">
              <ImageIcon className="w-8 h-8 mx-auto mb-2 opacity-60" />
              {trashOnly ? 'The trash is empty.' : search || folder || type || unusedOnly ? 'No files match your search or filters.' : 'No files yet. Upload your first image above.'}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {items.map((asset) => {
                const isSelected = selected?.id === asset.id;
                const isBulk = bulkIds.includes(asset.id);
                const thumbSrc = asset.variants.thumbnail ?? asset.url;
                return (
                  <div key={asset.id} className="relative">
                    <input
                      type="checkbox"
                      aria-label={`Select ${asset.originalName} for bulk actions`}
                      checked={isBulk}
                      onChange={(e) => {
                        setBulkIds((prev) =>
                          e.target.checked ? [...prev, asset.id] : prev.filter((id) => id !== asset.id)
                        );
                      }}
                      className="absolute top-2 left-2 z-10 h-6 w-6 rounded border-slate-600 bg-slate-900"
                    />
                    <button
                      type="button"
                      aria-label={`Select ${asset.originalName}`}
                      onClick={() => {
                        setSelected(asset);
                        setAltDraft(asset.altText ?? '');
                        setCaptionDraft(asset.caption ?? '');
                        setFocalDraft(asset.focalPoint ?? { x: 0.5, y: 0.5 });
                      }}
                      onDoubleClick={() => {
                        // Double-click puts the file in at once when this window is a picker.
                        if (selectable && onSelect && !trashOnly) onSelect(asset);
                      }}
                      className={`group relative w-full aspect-square rounded-md overflow-hidden border text-left transition bg-slate-900 ${
                        isSelected
                          ? 'border-blue-500 ring-2 ring-blue-500/40'
                          : 'border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      {asset.mimeType.startsWith('image/') ? (
                        <img
                          src={thumbSrc}
                          alt={asset.altText ?? ''}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-2 text-xs text-slate-400">
                          <span>{assetKindLabel(asset.mimeType)}</span>
                          <span className="truncate w-full text-center mt-1">{asset.originalName}</span>
                        </div>
                      )}
                      {isSelected && (
                        <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                          <Check className="w-3 h-3" />
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {!loading && hasMore && (
            <div className="flex justify-center py-3">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadMore()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 text-sm text-slate-100 disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Load more files
              </button>
            </div>
          )}

          {bulkIds.length > 0 && (
            <div className="rounded-2xl glass p-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-200">{bulkIds.length} selected</span>
              <input
                type="text"
                aria-label="Bulk alt text"
                value={bulkAlt}
                onChange={(e) => setBulkAlt(e.target.value)}
                placeholder="Bulk ALT text..."
                className="flex-1 min-w-[140px] px-2.5 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              />
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkAlt()}
                className="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100"
              >
                Apply ALT
              </button>
              <select
                aria-label="Move selected to folder"
                value=""
                disabled={bulkBusy}
                onChange={(e) => void moveBulk(e.target.value)}
                className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
              >
                <option value="">Move to…</option>
                <option value="root">Not in a folder</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{folderLabel(f.id)}</option>
                ))}
              </select>
              {trashOnly && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBulkRestore()}
                  className="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100"
                >
                  Restore Selected
                </button>
              )}
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkDelete()}
                className="px-3 py-1 rounded bg-red-600/20 hover:bg-red-600/30 text-xs text-red-300"
              >
                {trashOnly ? 'Delete Selected Forever' : 'Move Selected to Trash'}
              </button>
            </div>
          )}
        </div>

        {/* Inspector */}
        <div className="rounded-3xl glass p-4 h-fit space-y-4">
          {selected ? (
            <>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100 truncate">
                  {selected.originalName}
                </h3>
                {trashOnly && (
                  <button
                    type="button"
                    onClick={() => void handleRestore(selected.id)}
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100"
                  >
                    Restore
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDelete(selected.id)}
                  className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                  aria-label={trashOnly ? 'Delete asset forever' : 'Move asset to trash'}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <p role="status" className="text-xs text-emerald-400 empty:hidden">{saved?.id === selected.id ? saved.text : ''}</p>

              {selected.mimeType.startsWith('image/') && (
                <div className="space-y-2">
                  <div
                    className="relative w-full rounded border border-slate-800 bg-slate-950 overflow-hidden cursor-crosshair"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const x = Math.max(0, Math.min(1, Number(((e.clientX - rect.left) / rect.width).toFixed(3))));
                      const y = Math.max(0, Math.min(1, Number(((e.clientY - rect.top) / rect.height).toFixed(3))));
                      void handleSaveFocalPoint({ x, y });
                    }}
                    title="Click to set focal point"
                  >
                    <img
                      src={selected.variants.medium ?? selected.url}
                      alt={selected.altText ?? ''}
                      className="w-full max-h-48 object-contain block"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute w-3.5 h-3.5 -ml-1.5 -mt-1.5 rounded-full border-2 border-white bg-blue-500/80 pointer-events-none"
                      style={{ left: `${focalDraft.x * 100}%`, top: `${focalDraft.y * 100}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Click image to set focal point ({Math.round(focalDraft.x * 100)}%, {Math.round(focalDraft.y * 100)}%)
                  </p>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Crop aspect ratio"
                      value={cropRatio}
                      onChange={(e) => setCropRatio(e.target.value as 'free' | '1:1' | '4:3' | '16:9')}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                    >
                      <option value="free">Free</option>
                      <option value="1:1">1:1</option>
                      <option value="4:3">4:3</option>
                      <option value="16:9">16:9</option>
                    </select>
                    <button
                      type="button"
                      disabled={cropping}
                      onClick={() => void handleCropCopy()}
                      className="flex-1 px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 disabled:opacity-50"
                    >
                      {cropping ? 'Cropping...' : 'Save Cropped Copy'}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={cropping} onClick={() => void handleTransformCopy({ rotate: 270 })} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 disabled:opacity-50">
                      Turn left
                    </button>
                    <button type="button" disabled={cropping} onClick={() => void handleTransformCopy({ rotate: 90 })} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 disabled:opacity-50">
                      Turn right
                    </button>
                    <button type="button" disabled={cropping} onClick={() => void handleTransformCopy({ flipHorizontal: true })} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 disabled:opacity-50">
                      Flip sideways
                    </button>
                    <button type="button" disabled={cropping} onClick={() => void handleTransformCopy({ flipVertical: true })} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100 disabled:opacity-50">
                      Flip upside down
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400">Turning or flipping saves a new copy; the original picture stays.</p>
                </div>
              )}

              {isAudioMime(selected.mimeType) && <AudioPreview url={selected.url} name={selected.originalName} />}
              {isVideoMime(selected.mimeType) && <VideoPreview url={selected.url} name={selected.originalName} />}

              <div className="text-xs text-slate-400 space-y-1">
                <p>Type: {selected.mimeType}</p>
                {selected.width && selected.height && (
                  <p>
                    Dimensions: {selected.width} × {selected.height}px
                  </p>
                )}
                <p>Size: {(selected.fileSize / 1024).toFixed(1)} KB</p>
              </div>

              <AltTextField
                value={altDraft}
                onChange={setAltDraft}
                saving={savingAlt}
                onSave={() => void handleSaveAlt()}
              />
              <div className="space-y-1.5">
                <label htmlFor="media-caption" className="block text-xs font-medium text-slate-300">Caption</label>
                <div className="flex gap-2">
                  <input
                    id="media-caption"
                    type="text"
                    value={captionDraft}
                    onChange={(e) => setCaptionDraft(e.target.value)}
                    placeholder="Words shown under the picture..."
                    className="flex-1 px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                  />
                  <button type="button" onClick={() => void handleSaveCaption()} className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-100">
                    Save
                  </button>
                </div>
              </div>
              {usage !== null && (
                <div className="text-xs text-slate-400 space-y-1">
                  <p className="font-medium text-slate-300">Used in</p>
                  {usage.length === 0 ? <p>Nothing yet. It is safe to delete.</p> : (
                    <ul className="list-disc pl-4 space-y-0.5">
                      {usage.map((u, i) => (
                        <li key={i}>{u.label} <span className="text-slate-500">({u.kind.replace(/_/g, ' ')})</span></li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {selected.duplicateOf && (
                <p className="text-xs text-amber-300">This file is an exact copy of another file in the library.</p>
              )}
              {selected.mimeType.startsWith('image/') && (
                <label className="flex items-start gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={selected.decorative === true}
                    onChange={(e) => void handleDecorative(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>Decorative picture: needs no description (it is shown with empty alt text and is not listed as missing).</span>
                </label>
              )}

              {trashOnly && selected.deletedAt && (
                <p className="text-xs text-slate-400">In the trash since {adminDateTime(selected.deletedAt)}.</p>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-400 py-8 text-center">
              Select an asset to inspect details, edit ALT text, or insert.
            </p>
          )}
        </div>
      </div>
      {/* Stays at the bottom of the window: under the file details it was out of sight on most screens. */}
      {selectable && onSelect && selected && !trashOnly && (
        <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-950 px-4 py-3 shadow-2xl">
          <span className="min-w-0 truncate text-sm text-slate-200">{selected.originalName}</span>
          <button
            type="button"
            onClick={() => onSelect(selected)}
            className="shrink-0 px-5 py-2 rounded text-sm font-semibold text-white"
            style={brandStyle(settings.adminColor)}
          >
            Insert Selected Asset
          </button>
        </div>
      )}
    </div>
  );
}

interface AltTextFieldProps {
  value: string;
  onChange: (value: string) => void;
  saving: boolean;
  onSave: () => void;
}

/** ALT text input; the visible label is tied to the input so screen readers announce it. */
export function AltTextField({ value, onChange, saving, onSave }: AltTextFieldProps) {
  const inputId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block text-xs font-medium text-slate-300">
        ALT Text
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Describe this image..."
          className="flex-1 px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
        />
        <button
          type="button"
          disabled={saving}
          onClick={onSave}
          className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
        >
          {saving ? '...' : 'Save'}
        </button>
      </div>
    </div>
  );
}

interface MediaLibraryModalProps {
  open: boolean;
  settings: SiteBrandingSettings;
  onClose: () => void;
  onSelect: (asset: MediaAsset) => void;
}

export function MediaLibraryModal({ open, settings, onClose, onSelect }: MediaLibraryModalProps) {
  if (!open) return null;

  // Rendered into <body>: a `.glass` card (backdrop-filter) would otherwise trap the fixed window
  // under the page's right column (U31).
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Media Library" className="fixed inset-0 !m-0 z-50 bg-black/75 flex p-4 overflow-y-auto">
      {/* Focus starts inside, Tab stays inside, Escape closes, focus returns to the opener.
          Typing here is only searching, so Escape never asks about unsaved work. */}
      <ModalKeys onClose={onClose} askBeforeClose={false} />
      {/* m-auto centres a short window; a window taller than the screen scrolls from its top
          instead of having its top clipped away by flex centring. */}
      <div className="max-w-5xl w-full rounded-3xl glass-strong p-4 sm:p-6 shadow-2xl m-auto">
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-800">
          <h2 className="text-lg font-bold text-slate-100">Media Library</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-50"
            aria-label="Close Media Library"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <MediaManager
          settings={settings}
          selectable
          onSelect={(asset) => {
            onSelect(asset);
            onClose();
          }}
        />
      </div>
    </div>,
    document.body
  );
}

export function isAudioMime(mimeType: string): boolean {
  return mimeType === 'audio/mpeg' || mimeType === 'audio/mp4';
}

export function isVideoMime(mimeType: string): boolean {
  return mimeType === 'video/mp4' || mimeType === 'video/webm';
}

/** Short label for the tile of a file that has no image preview. */
export function assetKindLabel(mimeType: string): string {
  return isAudioMime(mimeType) ? 'Audio' : isVideoMime(mimeType) ? 'Video' : 'PDF';
}

/** Plays an uploaded MP3 or M4A file in the details panel (served from this site, CSP media-src 'self'). */
export function AudioPreview({ url, name }: { url: string; name: string }) {
  return (
    <audio controls preload="none" src={url} aria-label={`Play ${name}`} className="w-full">
      <a href={url}>Download {name}</a>
    </audio>
  );
}

/** Plays an uploaded MP4 or WebM file in the details panel (served from this site, CSP media-src 'self'). */
export function VideoPreview({ url, name }: { url: string; name: string }) {
  return (
    <video controls preload="none" src={url} aria-label={`Play ${name}`} className="w-full max-h-64 rounded">
      <a href={url}>Download {name}</a>
    </video>
  );
}
