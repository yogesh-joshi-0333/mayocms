/** Tools → Page cache: how much this server holds, and a clear button for after a manual fix. */
import { counted } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { Eraser, Gauge } from 'lucide-react';
import { BusyButton } from './BusyButton';

interface CacheStats {
  entries: number;
  maxEntries: number;
  ttlMs: number;
  approxBytes: number;
  hits: number;
  misses: number;
  hitRatePercent: number | null;
}

export function CacheCard() {
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [path, setPath] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/v1/tools/cache').catch(() => null);
    const json = (await res?.json().catch(() => null)) as { data?: { cache: CacheStats } } | null;
    setCache(json?.data?.cache ?? null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const purge = async (paths?: string[]) => {
    const res = await fetch('/api/v1/tools/cache/purge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(paths ? { paths } : {}),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as {
      data?: { dropped: number; cache: CacheStats };
      error?: { message: string };
    } | null;
    if (res?.ok && json?.data) {
      setCache(json.data.cache);
      setMessage(
        paths
          ? `Cleared ${json.data.dropped} cached ${json.data.dropped === 1 ? 'copy' : 'copies'} of that page.`
          : `Cleared ${counted(json.data.dropped, 'cached page')}. Visitors get fresh pages now.`
      );
    } else {
      setMessage(json?.error?.message ?? 'That did not work. Try again.');
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <Gauge className="w-5 h-5" aria-hidden="true" /> Page cache
        </h2>
        <BusyButton
          type="button"
          onClick={() => purge()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
        >
          <Eraser className="w-3.5 h-3.5" aria-hidden="true" /> Clear all cached pages
        </BusyButton>
      </div>
      <p className="text-sm text-slate-400">
        Public pages are kept in memory for up to {cache ? Math.round(cache.ttlMs / 60_000) : 10} minutes so visitors
        load them fast. Editing content clears the affected pages by itself; clear by hand after a fix outside Mayo.
      </p>
      {cache ? (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">Pages held</dt>
            <dd className="text-xl font-bold text-slate-100">
              {cache.entries} <span className="text-sm font-normal text-slate-400">/ {cache.maxEntries}</span>
            </dd>
          </div>
          <div className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">Rough size</dt>
            <dd className="text-xl font-bold text-slate-100">{(cache.approxBytes / 1024).toFixed(0)} KB</dd>
          </div>
          <div className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">Served from cache</dt>
            <dd className="text-xl font-bold text-slate-100">
              {cache.hitRatePercent === null ? '—' : `${cache.hitRatePercent}%`}
            </dd>
          </div>
          <div className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">Hits / misses</dt>
            <dd className="text-xl font-bold text-slate-100">
              {cache.hits} / {cache.misses}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-sm text-slate-400">Cache counts could not be loaded.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-slate-300" htmlFor="cache-purge-path">
          Clear one page
        </label>
        <input
          id="cache-purge-path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/post/hello"
          className="px-3 py-1.5 rounded-md bg-slate-900 border border-slate-700 text-sm text-slate-100"
        />
        <button
          type="button"
          disabled={!path.trim().startsWith('/')}
          onClick={() => void purge([path.trim()])}
          className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50"
        >
          Clear this page
        </button>
      </div>
      {message && (
        <p role="status" className="text-sm text-slate-300">
          {message}
        </p>
      )}
    </div>
  );
}
