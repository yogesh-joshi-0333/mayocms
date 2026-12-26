import { CheckCircle2, XCircle, Loader2, ShieldCheck } from 'lucide-react';
import type { SystemHealthReport } from './types';

interface StepHealthProps {
  health: SystemHealthReport | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  setupCode: string;
  onSetupCodeChange: (code: string) => void;
  setupCodeError?: string;
}

export function StepHealth({ health, loading, error, onRetry, setupCode, onSetupCodeChange, setupCodeError }: StepHealthProps) {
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
      <div className="rounded border border-red-500/40 bg-red-500/10 p-5 text-center">
        <p className="text-red-300 text-sm mb-3">{error ?? 'Unable to load system health report.'}</p>
        <button
          type="button"
          onClick={onRetry}
          className="px-4 py-2 rounded bg-red-600 hover:bg-red-500 text-white text-sm font-medium transition"
        >
          Retry Health Check
        </button>
      </div>
    );
  }

  const checks = [
    {
      label: `Node.js Runtime (${health.nodeVersion})`,
      description: 'Requires Node.js 24 LTS (24.11 or newer) or 26 LTS (26.13 or newer)',
      ok: health.isNodeSupported,
    },
    {
      label: 'Data Directory Writable (data/)',
      description: 'Mayo keeps the database and the "already set up" marker here',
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
            className="flex items-start justify-between p-4 rounded-3xl glass"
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

      <div className="pt-2">
        <label htmlFor="setupCode" className="block text-sm font-medium text-slate-300 mb-1.5">
          Setup code
        </label>
        <input
          id="setupCode"
          type="text"
          value={setupCode}
          onChange={(e) => onSetupCodeChange(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          autoComplete="off"
          spellCheck={false}
          aria-describedby="setupCodeHelp"
          aria-invalid={Boolean(setupCodeError)}
          className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 font-mono tracking-wider focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <p id="setupCodeHelp" className="text-xs text-slate-400 mt-1">
          Shown in the terminal where Mayo started, and saved in the site folder as data/setup-token. Only someone with access to the server can see it.
        </p>
        {setupCodeError && <p className="text-xs text-red-400 mt-1">{setupCodeError}</p>}
      </div>
    </div>
  );
}
