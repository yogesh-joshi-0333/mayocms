import { useState } from 'react';
import { Database, Check, Loader2 } from 'lucide-react';
import type { SetupFormData } from './types';
import { plainErrorMessage } from '../ui';

interface StepDatabaseProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors?: Record<string, string>;
  experimentalPostgres?: boolean;
  experimentalMysql?: boolean;
  configuredDatabase?: 'postgres' | 'mysql' | null;
}

/** Database servers offered next to SQLite (each only when its experimental flag is on). */
const SERVER_ENGINES = [
  {
    type: 'postgres',
    label: 'PostgreSQL',
    driver: 'node-postgres',
    placeholder: 'postgresql://user:password@localhost:5432/mayo',
  },
  {
    type: 'mysql',
    label: 'MySQL / MariaDB',
    driver: 'mysql2',
    placeholder: 'mysql://user:password@localhost:3306/mayo',
  },
] as const;

export function StepDatabase({
  formData,
  onChange,
  errors = {},
  experimentalPostgres = false,
  experimentalMysql = false,
  configuredDatabase = null,
}: StepDatabaseProps) {
  const enabled = { postgres: experimentalPostgres, mysql: experimentalMysql };
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/v1/setup/test-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': formData.setupCode },
        body: JSON.stringify({
          databaseType: formData.databaseType,
          databaseUrl: formData.databaseUrl.trim(),
        }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { ok: boolean; message: string };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        setTestResult({ ok: false, message: json.error?.message ?? 'Connection test failed.' });
        return;
      }
      setTestResult({ ok: true, message: json.data.message });
    } catch (err) {
      setTestResult({
        ok: false,
        message: plainErrorMessage(err, 'Unable to reach server.'),
      });
    } finally {
      setTesting(false);
    }
  };

  if (configuredDatabase) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-slate-200">
          <Database className="w-5 h-5 text-blue-400" />
          <h2 className="text-lg font-semibold">Database Engine</h2>
        </div>
        <p className="text-sm text-slate-400">
          This server is already connected to a {configuredDatabase === 'postgres' ? 'PostgreSQL' : 'MySQL'} database, so there is nothing to choose here. Continue to the next step.
        </p>
      </div>
    );
  }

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
          onClick={() => {
            setTestResult(null);
            onChange({ databaseType: 'sqlite' });
          }}
          className={`w-full text-left p-4 rounded-md border transition flex items-start justify-between ${
            formData.databaseType === 'sqlite'
              ? 'border-blue-500 bg-blue-500/10'
              : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
          }`}
        >
          <div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-slate-100">Built-in database (SQLite)</span>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
                Recommended • nothing to set up
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              A single file stored in <code className="text-slate-300">data/mayo.db</code>.
              No external database server required.
            </p>
          </div>
          {formData.databaseType === 'sqlite' && (
            <span className="w-6 h-6 rounded-full bg-blue-500 text-white flex items-center justify-center shrink-0">
              <Check className="w-4 h-4" />
            </span>
          )}
        </button>

        {SERVER_ENGINES.filter((engine) => enabled[engine.type]).map((engine) => (
          <div
            key={engine.type}
            className={`rounded-md border transition ${
              formData.databaseType === engine.type
                ? 'border-blue-500 bg-blue-500/10'
                : 'border-slate-800 bg-slate-900/70 hover:border-slate-700'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                setTestResult(null);
                onChange({ databaseType: engine.type });
              }}
              className="w-full text-left p-4 flex items-start justify-between"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-100">{engine.label}</span>
                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">
                    Experimental
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  External {engine.label} database via <code className="text-slate-300">{engine.driver}</code>.
                </p>
              </div>
              {formData.databaseType === engine.type && (
                <span className="w-6 h-6 rounded-full bg-blue-500 text-white flex items-center justify-center shrink-0">
                  <Check className="w-4 h-4" />
                </span>
              )}
            </button>

            {formData.databaseType === engine.type && (
              <div className="px-4 pb-4 space-y-3 border-t border-slate-800/70 pt-3">
                <div>
                  <label htmlFor={`${engine.type}-url`} className="block text-xs font-medium text-slate-300 mb-1.5">
                    {engine.label} Connection URL
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      id={`${engine.type}-url`}
                      type="url"
                      value={formData.databaseUrl}
                      onChange={(e) => {
                        setTestResult(null);
                        onChange({ databaseUrl: e.target.value });
                      }}
                      placeholder={engine.placeholder}
                      className="flex-1 px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="button"
                      disabled={testing || !formData.databaseUrl.trim()}
                      onClick={() => void handleTestConnection()}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 disabled:opacity-50 shrink-0"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{testing ? 'Testing...' : 'Test Connection'}</span>
                    </button>
                  </div>
                  {errors.databaseUrl && (
                    <p role="alert" className="text-xs text-red-400 mt-1">{errors.databaseUrl}</p>
                  )}
                </div>

                {testResult && (
                  <div
                    role="status"
                    className={`p-2.5 rounded text-xs border ${
                      testResult.ok
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-red-500/40 bg-red-500/10 text-red-300'
                    }`}
                  >
                    {testResult.message}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
