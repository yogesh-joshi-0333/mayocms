/**
 * Post editor card: the post's language, its linked translations, and "add translation"
 * (creates a linked draft copy in another language). Hidden when the site has one language.
 */
import { useEffect, useState } from 'react';
import { Languages, Plus } from 'lucide-react';
import { failureMessage, plainErrorMessage } from '../ui';

/** "Gujarati" for `gu`. */
const languageName = (code: string): string => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
};

interface Translation {
  id: string;
  locale: string;
  title: string;
  status: string;
}

interface Props {
  postTypeSlug: string;
  postId?: string;
  locale: string;
  onLocaleChange: (locale: string) => void;
  source: { title: string; slug: string; excerpt: string; contentBlocks: Array<Record<string, unknown>> };
}

export function LanguageCard({ postTypeSlug, postId, locale, onLocaleChange, source }: Props) {
  const [supported, setSupported] = useState<string[]>([]);
  const [translations, setTranslations] = useState<Translation[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/v1/settings/locales')
      .then((r) => r.json())
      .then((j: { data?: { supportedLocales: string[] } }) => setSupported(j.data?.supportedLocales ?? []));
  }, []);

  useEffect(() => {
    if (!postId) return;
    void fetch(`/api/v1/content/${postTypeSlug}/${postId}/translations`)
      .then((r) => r.json())
      .then((j: { data?: { items: Translation[] } }) => setTranslations(j.data?.items ?? []));
  }, [postId, postTypeSlug]);

  if (supported.length < 2) return null;

  const missing = supported.filter((code) => !translations.some((t) => t.locale === code) && code !== locale);

  const addTranslation = async (code: string) => {
    if (!postId) return;
    setBusy(code);
    setError(null);
    try {
      const created = await fetch(`/api/v1/content/${postTypeSlug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `${source.title} (${languageName(code)})`,
          // Slugs are unique per post type across languages, so the copy gets a suffix; its address goes without.
          slug: `${source.slug}-${code}`,
          excerpt: source.excerpt || undefined,
          contentBlocks: source.contentBlocks,
          locale: code,
          status: 'draft',
        }),
      });
      const json = (await created.json()) as { data?: { post: { id: string } }; error?: { message: string } };
      if (!created.ok || !json.data) throw new Error(json.error?.message ?? 'Could not create the translation.');
      const link = await fetch(`/api/v1/content/${postTypeSlug}/${postId}/translations/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPostId: json.data.post.id }),
      });
      if (!link.ok) throw new Error(`The translation was created but could not be linked. ${await failureMessage(link, '')}`);
      window.location.assign(`/admin/content/${postTypeSlug}/edit/${json.data.post.id}`);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not create the translation.'));
      setBusy(null);
    }
  };

  return (
    <div className="rounded-3xl glass p-5 space-y-3">
      <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
        <Languages className="w-4 h-4" aria-hidden="true" /> Language
      </h2>
      <div>
        <label htmlFor="post-locale" className="block text-xs font-medium text-slate-300 mb-1">This post is in</label>
        <select id="post-locale" value={locale} onChange={(e) => onLocaleChange(e.target.value)} className="w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs">
          {supported.map((c) => (
            <option key={c} value={c}>{languageName(c)}</option>
          ))}
        </select>
      </div>
      {postId && (
        <>
          {translations.filter((t) => t.id !== postId).length > 0 && (
            <ul className="space-y-1 text-xs">
              {translations
                .filter((t) => t.id !== postId)
                .map((t) => (
                  <li key={t.id}>
                    <a href={`/admin/content/${postTypeSlug}/edit/${t.id}`} className="text-blue-400 hover:text-blue-300 underline">
                      {languageName(t.locale)}: {t.title}
                    </a>{' '}
                    <span className="text-slate-400">({t.status})</span>
                  </li>
                ))}
            </ul>
          )}
          {missing.map((code) => (
            <button
              key={code}
              type="button"
              disabled={busy !== null}
              onClick={() => void addTranslation(code)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" /> {busy === code ? 'Creating...' : `Add ${languageName(code)} translation`}
            </button>
          ))}
          {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
        </>
      )}
    </div>
  );
}
