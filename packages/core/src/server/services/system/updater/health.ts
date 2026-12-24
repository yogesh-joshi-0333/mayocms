/**
 * @module services/system/updater/health.ts
 * @description After an update the new version must prove it works. Once the server is listening it asks its own
 * health endpoint; only a good answer confirms the update (otherwise the supervisor rolls back at the deadline).
 * It asks the address the server is bound to: with `HOST=10.0.0.5` nothing answers on 127.0.0.1.
 */

import { getMayoVersion } from '../../../config/version.js';
import { markHealthy, readUpdateState } from './updater.js';

interface Log {
  info: (message: string) => void;
  warn: (message: string) => void;
}

/**
 * The health URL for a server listening on `host`. A wildcard or missing host ("0.0.0.0", "::") is reached through
 * loopback; any other host is asked directly (IPv6 in brackets).
 */
export function healthProbeUrl(host: string | undefined, port: number): string {
  let h = (host ?? '').trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h === '' || h === '0.0.0.0') h = '127.0.0.1';
  else if (h === '::') h = '::1';
  return `http://${h.includes(':') ? `[${h}]` : h}:${port}/api/v1/health`;
}

/** Fire and forget: does nothing unless an update is waiting for confirmation. Never throws. */
export function confirmUpdateHealthy(siteDir: string, port: number, logger: Log, fetchFn: typeof fetch = fetch, host?: string): void {
  let state;
  try {
    state = readUpdateState(siteDir);
  } catch {
    return;
  }
  if (state.status !== 'pending-health' || state.to !== getMayoVersion()) return;
  const url = healthProbeUrl(host, port);
  const attempt = async (n: number): Promise<void> => {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok && markHealthy(siteDir, getMayoVersion())) {
        logger.info(`Update to ${getMayoVersion()} confirmed healthy.`);
        return;
      }
    } catch {
      // not ready yet
    }
    if (n < 10) setTimeout(() => void attempt(n + 1), 3000).unref();
    else logger.warn('The new version did not pass its health check; it will be rolled back.');
  };
  setTimeout(() => void attempt(1), 1500).unref();
}
