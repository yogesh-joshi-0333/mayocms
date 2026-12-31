import { brandStyle, plainErrorMessage } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw, Store } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { installBlockedReason, installStatusText } from '../marketplace-status';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { ListSearch, NoMatches, matchesSearch } from '../components/AdminList';

interface CatalogItem {
  slug: string;
  kind: 'plugin' | 'theme';
  name: string;
  version: string;
  description: string;
  author: string;
  permissions: string[];
  /** Trusted publisher key the package claims to be signed by; verified again on install. */
  signedBy: string | null;
  price?: string;
  tags?: string[];
  screenshotUrl?: string;
  buyUrl?: string;
  demoUrl?: string;
  /** A licence key for this item is stored on the server. */
  licensed?: boolean;
}

interface UpdateItem {
  slug: string;
  kind: 'plugin' | 'theme';
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  /** A newer release exists but needs a newer Mayo (the reason, from the server). */
  incompatible?: string;
}

export function MarketplaceView({ settings }: { settings: SiteBrandingSettings }) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [updates, setUpdates] = useState<UpdateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<'all' | 'plugin' | 'theme'>('all');
  const [keys, setKeys] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, updRes] = await Promise.all([fetch('/api/v1/marketplace/catalog'), fetch('/api/v1/marketplace/updates')]);
      const cat = (await catRes.json()) as { data?: { items: CatalogItem[]; dropped?: number }; error?: { message: string } };
      if (!catRes.ok || !cat.data) throw new Error(cat.error?.message ?? 'The marketplace could not be reached.');
      setItems(cat.data.items);
      setLoadFailed(false);
      if (cat.data.dropped) {
        setNotice(`${cat.data.dropped} catalogue ${cat.data.dropped === 1 ? 'entry was' : 'entries were'} left out because they did not validate. Everything else is shown.`);
      }
      const upd = (await updRes.json().catch(() => null)) as { data?: { items: UpdateItem[] } } | null;
      setUpdates(upd?.data?.items ?? []);
    } catch (err) {
      setError(plainErrorMessage(err, 'The marketplace could not be reached.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const forgetTypedKey = (id: string) => setKeys((k) => Object.fromEntries(Object.entries(k).filter(([name]) => name !== id)));

  const install = async (item: CatalogItem) => {
    const key = `${item.kind}:${item.slug}`;
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/marketplace/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: item.slug, kind: item.kind, licenceKey: keys[key]?.trim() || undefined }),
      });
      const json = (await res.json()) as { data?: { version: string; requiresConsent: boolean; signedBy: string | null }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Install failed.');
      const signature = json.data.signedBy ? ` Signature verified (${json.data.signedBy}).` : ' The package was not signed.';
      setNotice(
        json.data.requiresConsent
          ? `${item.name} ${json.data.version} installed.${signature} Turn it on in Plugins to review and approve what it may do.`
          : `${item.name} ${json.data.version} installed.${signature}${item.kind === 'theme' ? ' Activate it in Themes.' : ''}`
      );
      forgetTypedKey(key);
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'Install failed.'));
    } finally {
      setBusy(null);
    }
  };

  const removeLicence = async (item: CatalogItem) => {
    setBusy(`${item.kind}:${item.slug}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/marketplace/licences/${item.kind}/${item.slug}`, { method: 'DELETE' });
      const json = (await res.json()) as { data?: { released: boolean }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'The licence could not be removed.');
      forgetTypedKey(`${item.kind}:${item.slug}`);
      setNotice(
        json.data.released
          ? `Licence removed. It can now be used on another site; ${item.name} stays installed here.`
          : 'Licence removed from this site, but the store did not release it. Contact support if you cannot use it elsewhere.'
      );
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'The licence could not be removed.'));
    } finally {
      setBusy(null);
    }
  };

  const shown = items.filter((i) => (kind === 'all' || i.kind === kind) && matchesSearch(search, i.name, i.slug, i.description));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Store className="w-6 h-6" aria-hidden="true" /> Marketplace
          </h1>
          <p className="text-sm text-slate-400 mt-1">Install and update plugins and themes. Every download is checked against its published SHA-256 hash.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ListSearch value={search} onChange={setSearch} label="Search the marketplace" />
          <select aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm">
            <option value="all">Everything</option>
            <option value="plugin">Plugins</option>
            <option value="theme">Themes</option>
          </select>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-sm font-semibold bg-slate-800 text-slate-100">
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      {error && !(loadFailed && items.length === 0) && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}

      {loading ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      ) : loadFailed && items.length === 0 ? (
        <LoadErrorState what="marketplace" detail={error} onRetry={() => void load()} />
      ) : shown.length === 0 && search ? (
        <NoMatches onClear={() => setSearch('')} />
      ) : shown.length === 0 ? (
        !error && (
          <EmptyState title="Nothing here yet." purpose="Themes and plugins you can add to your site are listed here." />
        )
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {shown.map((item) => {
            const upd = updates.find((u) => u.slug === item.slug && u.kind === item.kind);
            const key = `${item.kind}:${item.slug}`;
            const paid = (item.price ?? 'free').toLowerCase() !== 'free';
            return (
              <div key={key} className="rounded-3xl glass p-5 flex flex-col gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-slate-100">{item.name}</h2>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-200">{item.kind === 'plugin' ? 'Plugin' : 'Theme'}</span>
                    {(item.price ?? 'free').toLowerCase() === 'free' ? (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Free</span>
                    ) : (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">{item.price}</span>
                    )}
                  </div>
                  {item.screenshotUrl && (
                    <img src={item.screenshotUrl} alt={`${item.name} preview`} loading="lazy" className="mt-2 w-full max-h-40 object-cover rounded border border-slate-800" />
                  )}
                  {item.demoUrl && /^https:\/\//i.test(item.demoUrl) && (
                    <a href={item.demoUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-xs underline text-sky-300">
                      View demo
                    </a>
                  )}
                  {item.tags && item.tags.filter((t) => t.toLowerCase() !== 'free').length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {item.tags.filter((t) => t.toLowerCase() !== 'free').map((t) => (
                        <span key={t} className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{t}</span>
                      ))}
                    </div>
                  )}
                  <p className="text-xs text-slate-400">
                    Version {item.version} by {item.author}
                  </p>
                  <p className="text-xs text-slate-400">{item.signedBy ? `Signed by ${item.signedBy}` : 'Unsigned'}</p>
                </div>
                <p className="text-sm text-slate-300 flex-1">{item.description}</p>
                {item.permissions.length > 0 && (
                  <p className="text-xs text-slate-400">Asks for: {item.permissions.join(', ')}</p>
                )}
                {paid && (
                  <div className="space-y-2">
                    {item.licensed ? (
                      <p className="text-xs text-slate-400">
                        Licence key saved.{' '}
                        <BusyButton type="button" onClick={() => removeLicence(item)} className="underline text-slate-300">
                          Remove licence
                        </BusyButton>
                      </p>
                    ) : (
                      <>
                        {item.buyUrl ? (
                          <a href={item.buyUrl} target="_blank" rel="noreferrer" className="inline-block px-3 py-1.5 rounded text-xs font-semibold bg-amber-400 text-slate-900">
                            Buy {item.name} ({item.price})
                          </a>
                        ) : (
                          <p className="text-xs text-slate-400">There is no buy link yet. Ask the seller for a licence key.</p>
                        )}
                        <label className="block text-xs text-slate-400">
                          I have a key
                          <input
                            type="text"
                            autoComplete="off"
                            spellCheck={false}
                            value={keys[key] ?? ''}
                            onChange={(e) => setKeys((k) => ({ ...k, [key]: e.target.value }))}
                            placeholder="MAYO-XXXXX-XXXXX-XXXXX-XXXXX"
                            className="mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className={upd?.incompatible ? 'text-xs text-amber-300' : 'text-xs text-slate-400'}>{installStatusText(upd)}</span>
                  {(!upd || upd.updateAvailable) && (
                    <button
                      title={installBlockedReason(paid, !!item.licensed, keys[key]) || undefined}
                      type="button"
                      disabled={busy === key || (paid && !item.licensed && !keys[key]?.trim())}
                      onClick={() => void install(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold disabled:opacity-50"
                      style={brandStyle(settings.adminColor)}
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      {busy === key ? 'Installing...' : upd ? 'Update' : 'Install'}
                    </button>
                  )}
                </div>
                {(!upd || upd.updateAvailable) && installBlockedReason(paid, !!item.licensed, keys[key]) && (
                  <p className="text-xs text-amber-300">{installBlockedReason(paid, !!item.licensed, keys[key])}</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
