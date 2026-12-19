/**
 * @module services/system/updater/health.ts
 * @description After an update the new version must prove it works. Once the server is listening it asks its own
 * health endpoint; only a good answer confirms the update (otherwise the supervisor rolls back at the deadline).
 */

import { getMayoVersion } from '../../../config/version.js';
import { markHealthy, readUpdateState } from './updater.js';

interface Log {
  info: (message: string) => void;
  warn: (message: string) => void;
}

/** Fire and forget: does nothing unless an update is waiting for confirmation. Never throws. */
export function confirmUpdateHealthy(siteDir: string, port: number, logger: Log, fetchFn: typeof fetch = fetch): void {
  let state;
  try {
    state = readUpdateState(siteDir);
  } catch {
    return;
  }
  if (state.status !== 'pending-health' || state.to !== getMayoVersion()) return;
  const attempt = async (n: number): Promise<void> => {
    try {
      const res = await fetchFn(`http://127.0.0.1:${port}/api/v1/health`, { signal: AbortSignal.timeout(5000) });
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
