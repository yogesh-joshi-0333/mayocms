import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Check, Image as ImageIcon, Loader2, Search, Trash2, Upload, X } from 'lucide-react';
import type { MediaAsset, SiteBrandingSettings } from '../types';

interface MediaManagerProps {
  settings: SiteBrandingSettings;
  selectable?: boolean;
  onSelect?: (asset: MediaAsset) => void;
}

export function MediaManager({ settings, selectable = false, onSelect }: MediaManagerProps) {
  const [items, setItems] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<MediaAsset | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const [savingAlt, setSavingAlt] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadMedia = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '48' });
      if (search.trim()) params.set('search', search.trim());

      const res = await fetch(`/api/v1/media?${params.toString()}`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: MediaAsset[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load media library.');
      }
      setItems(json.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load media.');
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    void loadMedia();
  }, [loadMedia]);

  const uploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append('file', file);
        const res = await fetch('/api/v1/media/upload', {
          method: 'POST',
          body: form,
        });
        const json = (await res.json()) as {
          success: boolean;
          data?: MediaAsset;
          error?: { message: string };
        };
        if (!res.ok || !json.success || !json.data) {
          throw new Error(json.error?.message ?? `Failed to upload ${file.name}`);
        }
        setSelected(json.data);
        setAltDraft(json.data.altText ?? '');
      }
      await loadMedia();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    void uploadFiles(e.target.files);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    void uploadFiles(e.dataTransfer.files);
  };

  const handleSaveAlt = async () => {
    if (!selected) return;
    setSavingAlt(true);
    try {
      const res = await fetch(`/api/v1/media/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ altText: altDraft }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { asset: MediaAsset };
      };
      if (res.ok && json.success && json.data) {
        setSelected(json.data.asset);
        await loadMedia();
      }
    } finally {
      setSavingAlt(false);
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/v1/media/${id}`, { method: 'DELETE' });
    if (res.ok) {
      if (selected?.id === id) setSelected(null);
      await loadMedia();
    }
  };

  return (
    <div className="space-y-5">
      {/* Upload Dropzone & Search */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search media by filename or ALT text..."
            className="w-full pl-10 pr-4 py-2 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 text-sm"
          />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
          onChange={handleFileChange}
          className="hidden"
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
          style={brandStyle(settings.primaryColor)}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Processing WebP...' : 'Upload Media'}</span>
        </button>
      </div>

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDrop}
        className="border-2 border-dashed border-slate-800 hover:border-slate-700 rounded-xl p-4 text-center text-xs text-slate-400 bg-slate-900/40"
      >
        Drag and drop images (JPEG, PNG, WebP, GIF) or PDFs here — images are automatically converted to responsive WebP variants.
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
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
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-10 text-center text-slate-400 text-sm">
              <ImageIcon className="w-8 h-8 mx-auto mb-2 opacity-60" />
              No media assets found. Upload your first image above.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {items.map((asset) => {
                const isSelected = selected?.id === asset.id;
                const thumbSrc = asset.variants.thumbnail ?? asset.url;
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => {
                      setSelected(asset);
                      setAltDraft(asset.altText ?? '');
                    }}
                    className={`group relative aspect-square rounded-xl overflow-hidden border text-left transition bg-slate-900 ${
                      isSelected
                        ? 'border-blue-500 ring-2 ring-blue-500/40'
                        : 'border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    {asset.mimeType.startsWith('image/') ? (
                      <img
                        src={thumbSrc}
                        alt={asset.altText ?? asset.originalName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center p-2 text-xs text-slate-400">
                        <span>PDF</span>
                        <span className="truncate w-full text-center mt-1">{asset.originalName}</span>
                      </div>
                    )}
                    {isSelected && (
                      <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                        <Check className="w-3 h-3" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Inspector */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 h-fit space-y-4">
          {selected ? (
            <>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100 truncate">
                  {selected.originalName}
                </h3>
                <button
                  type="button"
                  onClick={() => void handleDelete(selected.id)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                  aria-label="Delete asset"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {selected.mimeType.startsWith('image/') && (
                <img
                  src={selected.variants.medium ?? selected.url}
                  alt={selected.altText ?? selected.originalName}
                  className="w-full rounded-lg border border-slate-800 max-h-48 object-contain bg-slate-950"
                />
              )}

              <div className="text-xs text-slate-400 space-y-1">
                <p>Type: {selected.mimeType}</p>
                {selected.width && selected.height && (
                  <p>
                    Dimensions: {selected.width} × {selected.height}px
                  </p>
                )}
                <p>Size: {(selected.fileSize / 1024).toFixed(1)} KB</p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">ALT Text</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={altDraft}
                    onChange={(e) => setAltDraft(e.target.value)}
                    placeholder="Describe this image..."
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs"
                  />
                  <button
                    type="button"
                    disabled={savingAlt}
                    onClick={() => void handleSaveAlt()}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
                  >
                    {savingAlt ? '...' : 'Save'}
                  </button>
                </div>
              </div>

              {selectable && onSelect && (
                <button
                  type="button"
                  onClick={() => onSelect(selected)}
                  className="w-full py-2 rounded-lg text-sm font-semibold text-white"
                  style={brandStyle(settings.primaryColor)}
                >
                  Insert Selected Asset
                </button>
              )}
            </>
          ) : (
            <p className="text-xs text-slate-400 py-8 text-center">
              Select an asset to inspect details, edit ALT text, or insert.
            </p>
          )}
        </div>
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

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
      <div className="max-w-5xl w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl my-8">
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-800">
          <h2 className="text-lg font-bold text-slate-100">Media Library</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white"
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
    </div>
  );
}
