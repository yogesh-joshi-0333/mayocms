/** Dashboard "first steps": ticks itself from real data, can be dismissed per user, hidden when all done. */
import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, X } from 'lucide-react';
import { BusyButton } from './BusyButton';

interface Step {
  id: string;
  label: string;
  done: boolean;
  href: string;
}

export function FirstStepsCard({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [steps, setSteps] = useState<Step[] | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/v1/tools/first-steps');
        if (!res.ok) return;
        const json = (await res.json()) as { success: boolean; data?: { steps: Step[]; visible: boolean } };
        if (json.success && json.data?.visible) setSteps(json.data.steps);
      } catch {
        // The card is optional.
      }
    })();
  }, []);

  if (!steps) return null;
  const left = steps.filter((s) => !s.done).length;
  const doneCount = steps.length - left;

  const dismiss = async () => {
    setSteps(null);
    try {
      await fetch('/api/v1/tools/first-steps/dismiss', { method: 'POST' });
    } catch {
      // It returns next visit.
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-3" role="region" aria-label="First steps">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-100">Get started</h2>
          <p className="text-sm text-slate-400">{doneCount} of {steps.length} done — {left} {left === 1 ? 'step' : 'steps'} left to set up your site.</p>
        </div>
        <BusyButton type="button" aria-label="Dismiss first steps" onClick={() => dismiss()} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800">
          <X className="w-4 h-4" />
        </BusyButton>
      </div>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={doneCount}
        className="h-2 rounded-full bg-slate-800 overflow-hidden"
      >
        <div className="h-full bg-emerald-500" style={{ width: `${steps.length ? (doneCount / steps.length) * 100 : 0}%` }} />
      </div>
      <ul className="space-y-2">
        {steps.map((s) => (
          <li key={s.id} className="flex items-center gap-2 text-sm">
            {s.done ? <CheckCircle2 aria-label="Done" className="w-4 h-4 text-emerald-400" /> : <Circle aria-label="Not done" className="w-4 h-4 text-slate-500" />}
            {s.done ? (
              <span className="text-slate-500 line-through">{s.label}</span>
            ) : (
              <button type="button" onClick={() => onNavigate(s.href)} className="text-blue-400 hover:text-blue-300 underline">
                {s.label}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
