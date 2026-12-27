/** Dashboard card for the kind of site chosen at setup: one line per suggestion, each opens the page where the owner decides. Installs nothing by itself. */
import { useEffect, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';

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
          </li>
        ))}
      </ul>
    </div>
  );
}
