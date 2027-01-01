import { useEffect, useState } from 'react';
import { fetchToolsJson } from './tools-data';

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
    void fetchToolsJson('/api/v1/tools/hosting').then((data) => {
      if (live && data) setState(data as { capabilities: HostingCapabilities; checks: HostingCheck[] });
    });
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
