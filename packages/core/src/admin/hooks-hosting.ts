import { useEffect, useState } from 'react';

export interface Capability { available: boolean; reason?: string }
export interface HostingCapabilities {
  diskless: boolean;
  updates: Capability;
  localBackups: Capability;
  themeBuilding: Capability;
  addedPackages: Capability;
  docsUrl: string;
}
export interface HostingCheck { name: string; status: 'ok' | 'warn' | 'fail'; detail: string; setting?: string }

/** What this host can do (HO5) and what is missing (HO13). `null` until loaded; screens then keep their normal buttons. */
export function useHosting(): { capabilities: HostingCapabilities | null; checks: HostingCheck[] } {
  const [state, setState] = useState<{ capabilities: HostingCapabilities | null; checks: HostingCheck[] }>({ capabilities: null, checks: [] });
  useEffect(() => {
    let live = true;
    fetch('/api/v1/tools/hosting')
      .then((r) => r.json())
      .then((j: { success: boolean; data?: { capabilities: HostingCapabilities; checks: HostingCheck[] } }) => {
        if (live && j.success && j.data) setState(j.data);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  return state;
}

/** Short reason and docs link shown in place of a button that cannot work on this host. */
export function CapabilityNote({ cap, docsUrl }: { cap: Capability; docsUrl: string }) {
  return (
    <p className="text-sm text-slate-400">
      {cap.reason}{' '}
      <a href={docsUrl} target="_blank" rel="noreferrer" className="text-blue-400 underline">How to do this on your host</a>
    </p>
  );
}
