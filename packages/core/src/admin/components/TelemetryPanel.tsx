/** Settings → Privacy: opt-in anonymous usage statistics, with the exact payload shown. */
import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { brandStyle } from '../ui';
import { adminDateTime } from '../admin-dates';

interface TelemetryInfo {
  enabled: boolean;
  forcedOff: boolean;
  installId: string | null;
  lastSentAt: string | null;
  endpoint: string;
  payload: unknown;
}

export function TelemetryPanel({ adminColor }: { adminColor?: string }) {
  const [info, setInfo] = useState<TelemetryInfo | null>(null);
  const [showPayload, setShowPayload] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async (init?: RequestInit) => {
    const res = await fetch('/api/v1/settings/telemetry', init);
    const json = (await res.json()) as { data?: TelemetryInfo; error?: { message?: string } };
    if (!res.ok || !json.data) return setStatus({ ok: false, text: json.error?.message ?? 'Could not load or save the telemetry setting.' });
    setInfo(json.data);
    if (init) setStatus({ ok: true, text: 'Saved.' });
  };

  useEffect(() => {
    void load();
  }, []);

  const save = (body: { enabled: boolean; resetId?: boolean }) =>
    load({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  return (
    <section aria-labelledby="privacy-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="privacy-title" className="text-lg font-bold text-slate-100">Anonymous usage statistics</h2>
        <p className="text-sm text-slate-400 mt-1">
          Help improve Mayo by sending a small anonymous report once a week: Mayo and Node versions, operating system,
          database type, rough counts (like "11-100 posts") and which features are on. Never URLs, hostnames, emails,
          names, titles, plugin or theme names, or content. Off unless you turn it on.
        </p>
      </div>
      {status && (
        <div role={status.ok ? 'status' : 'alert'} className={`p-3 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {status.text}
        </div>
      )}
      {info?.forcedOff ? (
        <p className="text-sm text-slate-300">Turned off by the server administrator (<code>MAYO_TELEMETRY=off</code>).</p>
      ) : info ? (
        <>
          <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
            <input type="checkbox" checked={info.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
            Send anonymous usage statistics
          </label>
          {info.enabled && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <span>Last sent: {info.lastSentAt ? adminDateTime(info.lastSentAt) : 'not yet'}</span>
              <button
                type="button"
                onClick={() => void save({ enabled: true, resetId: true })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Reset install id
              </button>
            </div>
          )}
          <div>
            <button
              type="button"
              aria-expanded={showPayload}
              aria-controls="telemetry-payload"
              onClick={() => setShowPayload(!showPayload)}
              className="px-3.5 py-1.5 rounded text-xs font-semibold text-white"
              style={brandStyle(adminColor)}
            >
              {showPayload ? 'Hide' : 'Show exactly what is sent'}
            </button>
            {showPayload && (
              <div id="telemetry-payload" className="mt-3 space-y-2">
                <p className="text-xs text-slate-400">Sent to <code>{info.endpoint}</code>:</p>
                <pre tabIndex={0} role="region" aria-label="Report preview" className="p-3 rounded bg-slate-950 border border-slate-700 text-slate-200 text-xs overflow-x-auto">
                  {JSON.stringify(info.payload, null, 2)}
                </pre>
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
