/**
 * Process roles for running several copies of Mayo against one database.
 *
 *   JOBS_DISABLED=1  web-only node: serves HTTP, never runs scheduled work or the job queue.
 *   WORKER_ONLY=1    worker node: runs scheduled work and the job queue, opens no HTTP port.
 *
 * Both together make no sense (the process would do nothing), so that is a startup error.
 */
export interface ProcessMode {
  http: boolean;
  background: boolean;
}

const truthy = (v: string | undefined): boolean => /^(1|true|yes|on)$/i.test((v ?? '').trim());

export function resolveProcessMode(source: NodeJS.ProcessEnv = process.env): ProcessMode {
  const workerOnly = truthy(source.WORKER_ONLY);
  const jobsDisabled = truthy(source.JOBS_DISABLED);
  if (workerOnly && jobsDisabled) {
    throw new Error('WORKER_ONLY and JOBS_DISABLED cannot both be set: the process would neither serve requests nor run jobs.');
  }
  return { http: !workerOnly, background: !jobsDisabled };
}
