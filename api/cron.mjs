// Runs Mayo's background work (scheduled posts, queued jobs) once per call. Vercel Cron calls it with
// "Authorization: Bearer <CRON_SECRET>". With no CRON_SECRET set it still answers, but runs at most once per 5 minutes.
import { boot, missingSettings, sendNotReady } from './_boot.mjs';

export default async function handler(req, res) {
  const { cronSecretOk } = await import('../packages/core/dist/server/services/jobs/cron-endpoint.js');
  // A secret that is set must match. No secret (or a short one): open, but rationed below.
  const hasSecret = (process.env.CRON_SECRET ?? '').length >= 16;
  if (hasSecret && !cronSecretOk(req.headers.authorization, process.env.CRON_SECRET)) {
    res.statusCode = 401;
    res.end('Unauthorised');
    return;
  }
  if (missingSettings().length > 0) {
    sendNotReady(res, ['Not configured.']);
    return;
  }
  try {
    const { db } = await boot();
    const { runCronCycle, openCronMayRun } = await import('../packages/core/dist/server/services/jobs/cron-endpoint.js');
    if (hasSecret || (await openCronMayRun())) await runCronCycle(db);
    res.statusCode = 200;
    res.end('ok');
  } catch (err) {
    console.error('Mayo cron run failed:', err);
    res.statusCode = 500;
    res.end('Cron run failed. See the function log.');
  }
}
