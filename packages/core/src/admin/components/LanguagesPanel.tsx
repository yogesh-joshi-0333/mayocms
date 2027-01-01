/** Settings → Languages: which languages the site publishes in, and which one is the default. */
import { useEffect, useState } from 'react';
import { Plus, Save, X } from 'lucide-react';
import { brandStyle, failureMessage } from '../ui';
import { BusyButton } from './BusyButton';

const CODE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;
const COMMON: Array<[string, string]> = [
  ['en', 'English'], ['hi', 'Hindi'], ['gu', 'Gujarati'], ['fr', 'French'], ['de', 'German'], ['es', 'Spanish'],
  ['it', 'Italian'], ['pt', 'Portuguese'], ['ar', 'Arabic'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ru', 'Russian'],
];
const nameOf = (code: string) => COMMON.find(([c]) => c === code)?.[1] ?? code;

export function LanguagesPanel({ adminColor }: { adminColor?: string }) {
  const [supported, setSupported] = useState<string[]>([]);
  const [defaultLocale, setDefaultLocale] = useState('en');
  const [adding, setAdding] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void fetch('/api/v1/settings/locales')
      .then((r) => r.json())
      .then((j: { data?: { defaultLocale: string; supportedLocales: string[] } }) => {
        if (j.data) {
          setSupported(j.data.supportedLocales);
          setDefaultLocale(j.data.defaultLocale);
        }
      });
  }, []);

  const add = () => {
    const code = adding.trim();
    if (!CODE.test(code)) return setStatus({ ok: false, text: 'Use a language code like "fr" or "pt-BR".' });
    if (!supported.includes(code)) setSupported([...supported, code]);
    setAdding('');
    setStatus(null);
  };

  const save = async () => {
    const res = await fetch('/api/v1/settings/locales', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultLocale, supportedLocales: supported }),
    });
    setStatus(res.ok ? { ok: true, text: 'Languages saved.' } : { ok: false, text: await failureMessage(res, 'Could not save the languages.') });
  };

  return (
    <section aria-labelledby="languages-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="languages-title" className="text-lg font-bold text-slate-100">Languages</h2>
        <p className="text-sm text-slate-400 mt-1">
          Pages in the default language live at <code>/page</code>; other languages at <code>/fr/page</code>. Link translations of a post from the post editor.
        </p>
      </div>
      {status && (
        <div role={status.ok ? 'status' : 'alert'} className={`p-3 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {status.text}
        </div>
      )}
      <div>
        <p className="block text-sm font-medium text-slate-200 mb-2">Published languages</p>
        <ul className="flex flex-wrap gap-2">
          {supported.map((code) => (
            <li key={code} className="inline-flex items-center gap-1.5 pl-3 pr-1 py-1 rounded-full bg-slate-800 text-slate-100 text-sm">
              {nameOf(code)} <span className="text-slate-400 font-mono text-xs">{code}</span>
              <button
                type="button"
                aria-label={`Remove ${nameOf(code)}`}
                disabled={code === defaultLocale}
                title={code === defaultLocale ? 'The default language cannot be removed' : undefined}
                onClick={() => setSupported(supported.filter((c) => c !== code))}
                className="p-1 rounded-full hover:bg-slate-700 disabled:opacity-30"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor="add-language" className="block text-xs font-medium text-slate-300 mb-1">Add a language (code)</label>
          <input
            id="add-language"
            list="language-codes"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            placeholder="fr"
            className="w-40 px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
          />
          <datalist id="language-codes">
            {COMMON.map(([c, n]) => (
              <option key={c} value={c}>{n}</option>
            ))}
          </datalist>
        </div>
        <button type="button" onClick={add} className="inline-flex items-center gap-1 px-3 py-2 rounded-full bg-slate-800 text-slate-100 text-sm font-semibold">
          <Plus className="w-4 h-4" aria-hidden="true" /> Add
        </button>
      </div>
      <div>
        <label htmlFor="default-language" className="block text-sm font-medium text-slate-200 mb-1.5">Default language</label>
        <select id="default-language" value={defaultLocale} onChange={(e) => setDefaultLocale(e.target.value)} className="w-60 px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm">
          {supported.map((c) => (
            <option key={c} value={c}>{nameOf(c)} ({c})</option>
          ))}
        </select>
      </div>
      <div className="flex justify-end">
        <BusyButton type="button" onClick={() => save()} className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold" style={brandStyle(adminColor)}>
          <Save className="w-4 h-4" aria-hidden="true" /> Save languages
        </BusyButton>
      </div>
    </section>
  );
}
