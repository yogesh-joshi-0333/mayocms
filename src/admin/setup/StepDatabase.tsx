import { Database, Check } from 'lucide-react';
import type { SetupFormData } from './types';

interface StepDatabaseProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
}

export function StepDatabase({ formData, onChange }: StepDatabaseProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200">
        <Database className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">Database Engine</h2>
      </div>
      <p className="text-sm text-slate-400">
        Choose how your content, users, and custom post types are persisted.
      </p>

      <div className="space-y-3 mt-4">
        <button
          type="button"
          onClick={() => onChange({ databaseType: 'sqlite' })}
          className={`w-full text-left p-4 rounded-xl border transition flex items-start justify-between ${
            formData.databaseType === 'sqlite'
              ? 'border-blue-500 bg-blue-500/10'
              : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
          }`}
        >
          <div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-slate-100">Embedded SQLite (WAL Mode)</span>
              <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
                Recommended • Zero Config
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Single-file high-concurrency database stored in <code className="text-slate-300">data/astro-press.db</code>.
              No external database server required.
            </p>
          </div>
          {formData.databaseType === 'sqlite' && (
            <span className="w-6 h-6 rounded-full bg-blue-500 text-white flex items-center justify-center shrink-0">
              <Check className="w-4 h-4" />
            </span>
          )}
        </button>

        <div className="p-4 rounded-xl border border-slate-800/70 bg-slate-900/30 opacity-60 cursor-not-allowed">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-300">PostgreSQL / MySQL</span>
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-800 text-slate-400">
              Coming in v1.1
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            External multi-instance database adapter via Drizzle ORM.
          </p>
        </div>
      </div>
    </div>
  );
}
