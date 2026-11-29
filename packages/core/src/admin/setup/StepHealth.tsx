import { CheckCircle2, XCircle, Loader2, ShieldCheck } from 'lucide-react';
import type { SystemHealthReport } from './types';

interface StepHealthProps {
  health: SystemHealthReport | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export function StepHealth({ health, loading, error, onRetry }: StepHealthProps) {
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-slate-300">
        <Loader2 className="w-8 h-8 animate-spin text-blue-400 mb-3" />
        <p className="text-sm">Auditing server environment and directory permissions...</p>
      </div>
    );
  }

  if (error || !health) {
    return (
      <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-5 text-center">
        <p className="text-red-300 text-sm mb-3">{error ?? 'Unable to load system health report.'}</p>
        <button
          type="button"
          onClick={onRetry}
          className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-medium transition"
        >
          Retry Health Check
        </button>
      </div>
    );
  }

  const checks = [
    {
      label: `Node.js Runtime (${health.nodeVersion})`,
      description: 'Requires Node.js v26.13.0 LTS or higher',
      ok: health.isNodeSupported,
    },
    {
      label: 'Data Directory Writable (data/)',
      description: 'Required for SQLite WAL database and install lockfile',
      ok: health.permissions.dataDirectoryWritable,
    },
    {
      label: 'Uploads Directory Writable (uploads/)',
      description: 'Required for media assets and WebP image variants',
      ok: health.permissions.uploadsDirectoryWritable,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200 mb-2">
        <ShieldCheck className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">System Readiness Check</h2>
      </div>
      <p className="text-sm text-slate-400">
        Before we configure your site, let&apos;s verify that your Node.js environment meets all requirements.
      </p>

      <div className="space-y-3 mt-4">
        {checks.map((item) => (
          <div
            key={item.label}
            className="flex items-start justify-between p-4 rounded-xl border border-slate-800 bg-slate-900/70"
          >
            <div>
              <p className="text-sm font-medium text-slate-100">{item.label}</p>
              <p className="text-xs text-slate-400 mt-0.5">{item.description}</p>
            </div>
            {item.ok ? (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full">
                <CheckCircle2 className="w-4 h-4" /> Passed
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-red-400 bg-red-500/10 px-2.5 py-1 rounded-full">
                <XCircle className="w-4 h-4" /> Failed
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
