/** Dashboard card for the kind of site chosen at setup: one line per suggestion, each opens the page where the owner decides. Installs nothing by itself. */
import { useEffect, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { confirmDialog } from '../components/Dialog';
import { BusyButton } from './BusyButton';

interface Suggestion {
  type: 'theme' | 'plugin' | 'page';
  id: string;
  label: string;
  done: boolean;
}

const WHERE: Record<Suggestion['type'], string> = {
  theme: '/admin/themes',
  plugin: '/admin/plugins',
  page: '/admin/content/page',
};

export function SiteKindCard({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/v1/tools/site-kind-plan');
        if (!res.ok) return;
        const json = (await res.json()) as { success: boolean; data?: { kind: string | null; suggestions: Suggestion[] } };
        if (json.success && json.data?.kind && json.data.suggestions.some((s) => !s.done)) setItems(json.data.suggestions);
      } catch {
        // The card is optional.
      }
    })();
  }, []);

  const addSample = async (slug: string) => {
    setNote(null);
    try {
      const url = `/api/v1/themes/${encodeURIComponent(slug)}/sample-content`;
      const res = await fetch(url);
      const json = (await res.json()) as {
        success: boolean;
        data?: { available: boolean; plan: { addPages: number; addPosts: number; addTerms: number; addMedia?: number } | null };
      };
      const plan = json.data?.plan;
      if (!res.ok || !json.success || !json.data?.available || !plan) {
        setNote('This theme has no sample content to add.');
        return;
      }
      const ok = await confirmDialog({
        title: 'Add sample content?',
        message: `This adds ${plan.addPosts} posts, ${plan.addPages} pages, ${plan.addTerms} categories and tags and ${plan.addMedia ?? 0} pictures as a published example site, so visitors can see it. Nothing you have is changed, and you can remove it again in Themes.`,
        confirmText: 'Add sample content',
      });
      if (!ok) return;
      const add = await fetch(url, { method: 'POST' });
      const addJson = (await add.json()) as { success: boolean; error?: { message: string } };
      setNote(add.ok && addJson.success ? 'Sample content added and published. Remove it again in Themes if you do not want it.' : (addJson.error?.message ?? 'Could not add the sample content.'));
    } catch {
      setNote('Could not add the sample content.');
    }
  };

  if (!items) return null;

  return (
    <div className="rounded-3xl glass p-6 space-y-3" role="region" aria-label="Suggested for your site">
      <div>
        <h2 className="text-base font-bold text-slate-100">Suggested for your site</h2>
        <p className="text-sm text-slate-400">Based on what you are building. Nothing is installed until you open a line and agree.</p>
      </div>
      <ul className="space-y-2">
        {items.map((s) => (
          <li key={`${s.type}:${s.id}`} className="flex items-center gap-2 text-sm">
            {s.done ? <CheckCircle2 aria-label="Done" className="w-4 h-4 text-emerald-400" /> : <Circle aria-label="Not done" className="w-4 h-4 text-slate-500" />}
            {s.done ? (
              <span className="text-slate-500 line-through">{s.label}</span>
            ) : (
              <button type="button" onClick={() => onNavigate(WHERE[s.type])} className="text-blue-400 hover:text-blue-300 underline">
                {s.label}
              </button>
            )}
            {s.done && s.type === 'theme' && (
              <BusyButton type="button" onClick={() => addSample(s.id)} className="text-blue-400 hover:text-blue-300 underline">
                Add sample content
              </BusyButton>
            )}
          </li>
        ))}
      </ul>
      {note && (
        <p role="status" className="text-sm text-slate-300">
          {note}
        </p>
      )}
    </div>
  );
}
