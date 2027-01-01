import { useCallback, useEffect, useState } from 'react';
import { LayoutTemplate, Loader2, Palette } from 'lucide-react';
import { confirmDialog } from '../components/Dialog';
import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { LoadErrorState } from '../components/EmptyState';
import type { CustomPostType, SiteBrandingSettings } from '../types';

interface TemplateStatus {
  enabled: boolean;
  updatedAt: string | null;
  empty: boolean;
}

/** The parts of the site a design can replace. `part` completes "the theme's …". */
const SITE_PARTS = [
  { slug: '_header', name: 'Header', one: 'page', part: 'header' },
  { slug: '_footer', name: 'Footer', one: 'page', part: 'footer' },
  { slug: '_sidebar', name: 'Sidebar', one: 'page', part: 'sidebar' },
  { slug: '_after-post', name: 'Below a post', one: 'blog post', part: 'area below a post' },
  { slug: '_archive', name: 'Blog archive', one: 'blog, category and tag page', part: 'blog archive' },
  { slug: '_view-product', name: 'Shop product page', one: 'product page', part: 'product page' },
  { slug: '_view-cart', name: 'Cart page', one: 'cart page', part: 'cart page' },
  { slug: '_view-course', name: 'Course page', one: 'course page', part: 'course page' },
];

/** `_view-*` pages come from plugins: without one (or a design already made) their rows would do nothing. */
export const siteParts = (hasPlugin: boolean, status: Record<string, { empty: boolean }>) =>
  SITE_PARTS.filter((p) => !p.slug.startsWith('_view-') || hasPlugin || status[p.slug]?.empty === false);

interface Props {
  settings: SiteBrandingSettings;
  postTypes: CustomPostType[];
}

/**
 * Admin → Theme Builder: one visual design per post type ("all blog posts", "all pages", …), like
 * Elementor's Theme Builder. A single post or page can still get its own design from its editor.
 */
export function ThemeBuilderView({ settings, postTypes }: Props) {
  const [status, setStatus] = useState<Record<string, TemplateStatus>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasPlugin, setHasPlugin] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/design/templates');
      const json = (await res.json()) as { data?: { items: Record<string, TemplateStatus> }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not load the templates.');
      setStatus(json.data.items);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not load the templates.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetch('/api/v1/plugins?active=true')
      .then(async (res) => {
        if (res.ok) setHasPlugin(((await res.json()) as { data: { items: Array<{ isBuiltin: boolean }> } }).data.items.some((p) => !p.isBuiltin));
      })
      .catch(() => undefined); // unknown: keep every row
    void load();
    // Refresh when coming back from the editor tab.
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const types = [
    ...siteParts(hasPlugin, status),
    { slug: 'post', name: 'Blog posts', one: 'blog post', part: '' },
    { slug: 'page', name: 'Pages', one: 'page', part: '' },
    ...postTypes.filter((t) => t.slug !== 'post' && t.slug !== 'page').map((t) => ({ slug: t.slug, name: t.pluralName, one: t.singularName.toLowerCase(), part: '' })),
  ];

  const open = async ({ slug, name, one, part }: (typeof types)[number]) => {
    const ok = await confirmDialog({
      title: `Open the visual editor for ${part ? `the ${part}` : name.toLowerCase()}?`,
      message: part
        ? `It opens full screen in a new tab. Your design replaces the theme's ${part} (in the default theme and themes that support the Theme Builder).`
        : `It opens full screen in a new tab. The design you make is used for every ${one} that does not have its own design.`,
      confirmText: 'Open visual editor',
    });
    if (ok) window.open(`/admin/visual/${encodeURIComponent(slug)}/template`, '_blank');
  };

  const toggle = async (slug: string, enabled: boolean) => {
    setError(null);
    try {
      const get = await fetch(`/api/v1/design/templates/${encodeURIComponent(slug)}`);
      const { data } = (await get.json()) as { data: { template: { html: string; css: string; project: unknown } } };
      const res = await fetch(`/api/v1/design/templates/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data.template, enabled }),
      });
      if (!res.ok) throw new Error(await failureMessage(res, 'Could not change the template.'));
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not change the template.'));
    }
  };

  // Saved sections: designs stored as `_section-<name>`, used on many pages through the "Saved section" widget.
  const [newSection, setNewSection] = useState('');
  const sections = Object.keys(status)
    .filter((k) => k.startsWith('_section-') && !status[k]!.empty)
    .map((k) => k.slice('_section-'.length));
  const newSlug = newSection.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  const openSection = (slug: string) => window.open(`/admin/visual/${encodeURIComponent(`_section-${slug}`)}/template`, '_blank');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-100 flex items-center gap-2">
          <LayoutTemplate className="w-5 h-5" aria-hidden="true" /> Theme Builder
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Design how every blog post or page looks, visually. Drag in the post title, content, featured image, author and more; they fill in automatically for each post.
          To give one post or page its own design, open it and click <strong>Visual editor</strong>, then choose "Only this post".
        </p>
      </div>
      {error && Object.keys(status).length > 0 && <p className="text-sm text-red-400" role="alert">{error}</p>}
      {error && !loading && Object.keys(status).length === 0 ? (
        <LoadErrorState what="templates" detail={error} onRetry={() => void load()} />
      ) : loading && Object.keys(status).length === 0 ? (
        <div className="flex items-center gap-2 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading…
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {types.map((t) => {
            const s = status[t.slug];
            const has = s && !s.empty;
            return (
              <div key={t.slug} className="rounded-2xl glass border border-slate-800 p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-slate-100">{t.name}</h2>
                  <span className={`text-[11px] px-2 py-0.5 rounded-full border ${has && s.enabled ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10' : 'text-slate-400 border-slate-700'}`}>
                    {has ? (s.enabled ? 'Template on' : 'Template off') : 'Theme layout'}
                  </span>
                </div>
                <p className="text-xs text-slate-400">
                  {t.part && !has
                    ? `Uses the active theme's ${t.part}. Create a design to replace it on every ${t.one}.`
                    : has
                    ? s.enabled
                      ? t.part
                        ? `Your design is used on every ${t.one}.`
                        : `Every ${t.one} uses your design (except ${t.one}s with their own design).`
                      : t.part
                        ? `Your design is saved but switched off: the site uses the theme's ${t.part}.`
                        : `Your design is saved but switched off: ${t.name.toLowerCase()} use the theme's layout.`
                    : `${t.name} use the active theme's layout. Create a design to change how all of them look.`}
                </p>
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => void open(t)}
                    aria-label={`${has ? 'Edit' : 'Create'} design: ${t.name}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-white"
                    style={brandStyle(settings.adminColor)}
                  >
                    <Palette className="w-3.5 h-3.5" aria-hidden="true" /> {has ? 'Edit design' : 'Create design'}
                  </button>
                  {has && (
                    <label className="flex items-center gap-1.5 text-xs text-slate-300">
                      <input type="checkbox" checked={s.enabled} onChange={(e) => void toggle(t.slug, e.target.checked)} />
                      {t.part ? 'Use on the site' : `Use for all ${t.name.toLowerCase()}`}
                    </label>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <section className="rounded-2xl glass border border-slate-800 p-5 flex flex-col gap-3" aria-labelledby="saved-sections-h">
        <h2 id="saved-sections-h" className="text-base font-bold text-slate-100">Saved sections</h2>
        <p className="text-xs text-slate-400">
          Design a section once (a banner, a call to action) and use it on many pages with the <strong>Saved section</strong> block. Change it here and every page changes.
        </p>
        {sections.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {sections.map((s) => (
              <li key={s}>
                <button type="button" onClick={() => openSection(s)} className="px-3 py-1.5 rounded text-xs border border-slate-700 text-slate-200">
                  {s} — Edit
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">{error && Object.keys(status).length === 0 ? 'Saved sections could not be loaded.' : 'No saved sections yet.'}</p>
        )}
        <form
          className="flex items-center gap-2 pt-2 border-t border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            if (newSlug) openSection(newSlug);
          }}
        >
          <label className="text-xs text-slate-300" htmlFor="new-section-name">Name</label>
          <input
            id="new-section-name"
            value={newSection}
            onChange={(e) => setNewSection(e.target.value)}
            placeholder="promo-banner"
            maxLength={50}
            className="px-2 py-1 rounded text-xs bg-slate-900 border border-slate-700 text-slate-100"
          />
          <button type="submit" disabled={!newSlug} className="px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
            Create section
          </button>
        </form>
      </section>
    </div>
  );
}
