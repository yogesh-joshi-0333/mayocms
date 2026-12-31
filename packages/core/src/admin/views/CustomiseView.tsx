import { brandStyle, failureMessage, SITE_PRESETS, plainErrorMessage } from '../ui';
import { ColorPalette } from '../components/ColorPalette';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { Image as ImageIcon, Loader2, RotateCcw, Send, SlidersHorizontal, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { FONT_FAMILY_KEYS, FONT_FAMILY_LABELS, type FontFamilyKey } from '../../shared/fonts';
import { DEFAULT_UI_BUTTONS, DEFAULT_UI_CORNERS, DEFAULT_UI_SPACING, type UiButtons, type UiCorners, type UiSpacing } from '../../shared/ui-tokens';
import { LoadErrorState } from '../components/EmptyState';

const CORNER_CHOICES: Array<[UiCorners, string]> = [['sharp', 'Square'], ['soft', 'Soft'], ['round', 'Round']];
const SPACING_CHOICES: Array<[UiSpacing, string]> = [['compact', 'Compact'], ['normal', 'Normal'], ['roomy', 'Roomy']];
const BUTTON_CHOICES: Array<[UiButtons, string]> = [['square', 'Square'], ['rounded', 'Rounded'], ['pill', 'Pill']];

interface Draft {
  siteTitle: string;
  siteTagline: string;
  primaryColor: string;
  logoUrl: string;
  headerMenuId: string | null;
  uiCorners: UiCorners;
  uiButtons: UiButtons;
  uiSpacing: UiSpacing;
  fontFamily: FontFamilyKey;
}

interface MenuSummary {
  id: string;
  name: string;
  location: 'header' | 'footer' | 'none';
}

interface CustomiseViewProps {
  settings: SiteBrandingSettings;
  onSettingsUpdated: (next: SiteBrandingSettings) => void;
}

function LookChoice<T extends string>({ legend, name, choices, current, onPick }: { legend: string; name: string; choices: Array<[T, string]>; current: T; onPick: (v: T) => void }) {
  return (
    <fieldset>
      <legend className="block text-sm font-medium text-slate-200 mb-1.5">{legend}</legend>
      <div className="flex gap-2">
        {choices.map(([value, label]) => (
          <label key={value} className="flex-1 text-center text-xs font-medium px-2 py-2 rounded border border-slate-700 text-slate-200 cursor-pointer has-[:checked]:bg-slate-700 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-slate-300">
            <input type="radio" className="sr-only" name={name} value={value} checked={current === value} onChange={() => onPick(value)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const inputClass = 'w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

/**
 * Live theme customiser: changes are stored as a server-side draft for this session only and the
 * preview frame reloads with `?mayo_preview=1`. Nothing is public until Publish.
 */
export function CustomiseView({ settings, onSettingsUpdated }: CustomiseViewProps) {
  const [menus, setMenus] = useState<MenuSummary[]>([]);
  const [saved, setSaved] = useState<Draft | null>(null);
  const [form, setForm] = useState<Draft | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [previewSrc, setPreviewSrc] = useState('/?mayo_preview=1');
  const [busy, setBusy] = useState<'publish' | 'discard' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pickLogo, setPickLogo] = useState(false);
  // Leaving with changes that are not published asks first (U40). Ready once the saved values have loaded.
  const guard = useUnsavedGuard(JSON.stringify(form), saved !== null && form !== null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<Promise<boolean> | null>(null);

  const reloadPreview = useCallback(() => {
    let path = '/';
    try {
      path = frameRef.current?.contentWindow?.location.pathname || '/';
    } catch {
      // keep '/'
    }
    setPreviewSrc(`${path}?mayo_preview=1&v=${Date.now()}`);
  }, []);

  useEffect(() => {
    // A server fault must not open the form with empty values: publishing them would replace the real ones.
    const get = async (url: string) => {
      const res = await fetch(url);
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      return (await res.json().catch(() => null)) as unknown;
    };
    setLoadFailed(false);
    void (async () => {
      const menusJson = (await get('/api/v1/menus')) as {
        data?: { items: MenuSummary[] };
      } | null;
      const items = menusJson?.data?.items ?? [];
      setMenus(items);
      const current: Draft = {
        siteTitle: settings.siteTitle,
        siteTagline: settings.siteTagline,
        primaryColor: settings.primaryColor,
        logoUrl: settings.logoUrl,
        headerMenuId: items.find((m) => m.location === 'header')?.id ?? null,
        uiCorners: DEFAULT_UI_CORNERS,
        uiButtons: DEFAULT_UI_BUTTONS,
        uiSpacing: DEFAULT_UI_SPACING,
        fontFamily: 'system',
      };
      // Pick up an unpublished draft from earlier in this session.
      const draftJson = (await get('/api/v1/customizer/draft')) as {
        data?: { draft: Partial<Draft> | null; saved?: Pick<Draft, 'uiCorners' | 'uiButtons' | 'uiSpacing' | 'fontFamily'> };
      } | null;
      const published: Draft = { ...current, ...(draftJson?.data?.saved ?? {}) };
      setSaved(published);
      setForm({ ...published, ...(draftJson?.data?.draft ?? {}) });
    })().catch(() => setLoadFailed(true));
    // Initial values only: later settings changes come from Publish here.
  }, [attempt]);

  const sendDraft = useCallback(
    async (next: Draft): Promise<boolean> => {
      const res = await fetch('/api/v1/customizer/draft', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
      if (!res.ok) {
        setError(json?.error?.message ?? 'The preview could not be updated.');
        return false;
      }
      setError(null);
      reloadPreview();
      return true;
    },
    [reloadPreview]
  );

  const update = (patch: Partial<Draft>) => {
    if (!form) return;
    const next = { ...form, ...patch };
    setForm(next);
    setNotice(null);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      pending.current = sendDraft(next);
    }, 350);
  };

  const publish = async () => {
    if (!form) return;
    setBusy('publish');
    setNotice(null);
    window.clearTimeout(timer.current);
    try {
      if (!(await sendDraft(form))) return;
      const res = await fetch('/api/v1/customizer/publish', { method: 'POST' });
      const json = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
      if (!res.ok) throw new Error(json?.error?.message ?? 'Publishing failed.');
      setSaved(form);
      guard.markSaved(JSON.stringify(form));
      onSettingsUpdated({
        ...settings,
        siteTitle: form.siteTitle,
        siteTagline: form.siteTagline,
        primaryColor: form.primaryColor,
        logoUrl: form.logoUrl,
      });
      setNotice('Published. Visitors now see these changes.');
      reloadPreview();
    } catch (err) {
      setError(plainErrorMessage(err, 'Publishing failed.'));
    } finally {
      setBusy(null);
    }
  };

  const discard = async () => {
    if (!saved) return;
    setBusy('discard');
    window.clearTimeout(timer.current);
    await pending.current?.catch(() => false);
    try {
      const res = await fetch('/api/v1/customizer/draft', { method: 'DELETE' });
      if (!res.ok) {
        setError(await failureMessage(res, 'Could not discard the draft. Your changes are still saved as a draft.'));
        return;
      }
      setForm(saved);
      guard.markSaved(JSON.stringify(saved));
      setError(null);
      setNotice('Changes discarded.');
      reloadPreview();
    } finally {
      setBusy(null);
    }
  };

  const dirty = Boolean(form && saved && JSON.stringify(form) !== JSON.stringify(saved));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <SlidersHorizontal className="w-6 h-6" aria-hidden="true" /> Customise
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Try colours, logo, title, font, corners, buttons, spacing and menu on your live site. Only you see the preview until you publish.
        </p>
      </div>

      {error && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {notice && <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{notice}</div>}

      {!form && loadFailed ? (
        <LoadErrorState what="theme settings" onRetry={() => setAttempt((n) => n + 1)} />
      ) : !form ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-5 items-start">
          <form
            className="rounded-3xl glass p-5 space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void publish();
            }}
          >
            <div>
              <label htmlFor="customise-site-title" className="block text-sm font-medium text-slate-200 mb-1.5">Site title</label>
              <input
                id="customise-site-title"
                type="text"
                required
                maxLength={100}
                value={form.siteTitle}
                onChange={(e) => update({ siteTitle: e.target.value })}
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="customise-tagline" className="block text-sm font-medium text-slate-200 mb-1.5">Tagline</label>
              <input
                id="customise-tagline"
                type="text"
                maxLength={200}
                value={form.siteTagline}
                onChange={(e) => update({ siteTagline: e.target.value })}
                className={inputClass}
              />
            </div>
            <ColorPalette
              label="Site colour"
              value={form.primaryColor}
              presets={SITE_PRESETS}
              onChange={(v) => update({ primaryColor: v })}
              help="Accent colour of the public website."
            />
            <div>
              <label htmlFor="customise-logo" className="block text-sm font-medium text-slate-200 mb-1.5">Logo</label>
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <button
                  type="button"
                  onClick={() => setPickLogo(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-medium"
                >
                  <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" /> Choose or upload logo
                </button>
                {form.logoUrl && (
                  <>
                    <img src={form.logoUrl} alt="Logo preview" className="h-8 w-8 rounded object-cover border border-slate-700" />
                    <button
                      type="button"
                      onClick={() => update({ logoUrl: '' })}
                      aria-label="Remove logo"
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
              <input
                id="customise-logo"
                type="text"
                maxLength={500}
                value={form.logoUrl}
                onChange={(e) => update({ logoUrl: e.target.value })}
                placeholder="Or paste a logo URL"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor="customise-font" className="block text-sm font-medium text-slate-200 mb-1.5">Font</label>
              <select id="customise-font" value={form.fontFamily} onChange={(e) => update({ fontFamily: e.target.value as FontFamilyKey })} className={inputClass}>
                {FONT_FAMILY_KEYS.map((k) => (
                  <option key={k} value={k}>{FONT_FAMILY_LABELS[k]}</option>
                ))}
              </select>
            </div>
            <LookChoice legend="Corners" name="customise-corners" choices={CORNER_CHOICES} current={form.uiCorners} onPick={(v) => update({ uiCorners: v })} />
            <LookChoice legend="Buttons" name="customise-buttons" choices={BUTTON_CHOICES} current={form.uiButtons} onPick={(v) => update({ uiButtons: v })} />
            <LookChoice legend="Spacing" name="customise-spacing" choices={SPACING_CHOICES} current={form.uiSpacing} onPick={(v) => update({ uiSpacing: v })} />
            {menus.length > 0 && (
              <div>
                <label htmlFor="customise-header-menu" className="block text-sm font-medium text-slate-200 mb-1.5">Header menu</label>
                <select
                  id="customise-header-menu"
                  value={form.headerMenuId ?? ''}
                  onChange={(e) => update({ headerMenuId: e.target.value || null })}
                  className={inputClass}
                >
                  <option value="">Default (home and post type archives)</option>
                  {menus.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={busy !== null || !dirty}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm font-semibold disabled:opacity-50"
                style={brandStyle(settings.adminColor)}
              >
                {busy === 'publish' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
                Publish
              </button>
              <button
                type="button"
                disabled={busy !== null || !dirty}
                onClick={() => void discard()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-sm font-semibold bg-slate-800 text-slate-100 disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" /> Discard
              </button>
              <span className="text-xs text-slate-400" aria-live="polite">{dirty ? 'Unpublished changes' : 'No changes'}</span>
            </div>
          </form>

          <div className="rounded-3xl glass-strong p-2 overflow-hidden">
            <iframe
              ref={frameRef}
              src={previewSrc}
              title="Site preview with your unpublished changes"
              className="w-full h-[75vh] rounded-2xl bg-white"
            />
          </div>
        </div>
      )}

      <MediaLibraryModal
        open={pickLogo}
        settings={settings}
        onClose={() => setPickLogo(false)}
        onSelect={(asset) => {
          update({ logoUrl: asset.url });
          setPickLogo(false);
        }}
      />
    </div>
  );
}
