/** Tools → Find & replace: preview text replacements across content, then apply. */
import { useState } from 'react';
import { Replace } from 'lucide-react';
import { confirmDialog } from './Dialog';

interface FindReplaceData {
  applied: boolean;
  replacements: number;
  scanned: number;
  truncated: boolean;
  posts: Array<{ id: string; title: string; slug: string; postTypeSlug: string; count: number }>;
}

const field = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

const counted = (n: number, word: string, plural = 's') => `${n} ${word}${n === 1 ? '' : plural}`;

export function FindReplaceCard() {
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(true);
  const [wholeWord, setWholeWord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FindReplaceData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (apply: boolean) => {
    if (!find || find === replace) {
      setError('Enter text to find, different from the replacement.');
      return;
    }
    if (apply) {
      const sure = await confirmDialog({
        title: `Replace in ${counted(result?.posts.length ?? 0, 'item')}?`,
        message: 'Titles, excerpts, SEO fields and text change. Links and trashed items stay as they are. The version before the change is kept in each item\'s revisions, unless you have switched revisions off.',
        confirmText: 'Replace everywhere',
        danger: true,
      });
      if (!sure) return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/tools/find-replace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ find, replace, apply, caseSensitive, wholeWord }),
      });
      const json = (await res.json().catch(() => null)) as { data?: FindReplaceData; error?: { message?: string } } | null;
      if (res.ok && json?.data) setResult(json.data);
      else setError(json?.error?.message ?? 'Find & replace failed. Your role may not allow it.');
    } catch {
      setError('Find & replace failed. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
        <Replace className="w-5 h-5 text-blue-400" aria-hidden="true" /> Find &amp; replace
      </h2>
      <p className="text-sm text-slate-400">
        Replace words in titles, excerpts, SEO fields and the text of posts and pages. Preview first: nothing changes until you apply.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-sm text-slate-300 space-y-1">
          <span>Find</span>
          <input aria-label="Find text" value={find} onChange={(e) => { setFind(e.target.value); setResult(null); }} className={field} />
        </label>
        <label className="text-sm text-slate-300 space-y-1">
          <span>Replace with</span>
          <input aria-label="Replace with" value={replace} onChange={(e) => { setReplace(e.target.value); setResult(null); }} className={field} />
        </label>
      </div>
      <div className="flex flex-wrap gap-4 text-sm text-slate-300">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={caseSensitive} onChange={(e) => { setCaseSensitive(e.target.checked); setResult(null); }} /> Match case
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={wholeWord} onChange={(e) => { setWholeWord(e.target.checked); setResult(null); }} /> Whole words only
        </label>
      </div>
      <div className="flex gap-2">
        <button type="button" disabled={busy || !find} onClick={() => void run(false)} className="px-4 py-2 rounded bg-slate-800 hover:bg-slate-700 text-sm font-semibold text-slate-100 disabled:opacity-50">
          Preview
        </button>
        <button
          type="button"
          disabled={busy || !result || result.applied || result.replacements === 0}
          onClick={() => void run(true)}
          className="px-4 py-2 rounded bg-slate-100 text-slate-900 text-sm font-semibold disabled:opacity-50"
        >
          Apply replacements
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {result && (
        <div role="status" className="text-sm text-slate-300 space-y-2">
          <p>
            {result.applied ? 'Replaced' : 'Would replace'} {counted(result.replacements, 'match', 'es')} in {result.truncated ? 'more than ' : ''}{counted(result.posts.length, 'item')}. {counted(result.scanned, 'item')} checked.
          </p>
          <ul className="space-y-1 text-xs text-slate-400">
            {result.posts.slice(0, 20).map((p) => (
              <li key={p.id}>{p.title} ({p.postTypeSlug}/{p.slug}) — {p.count}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
