// Runs Mayo's background work (scheduled posts, queued jobs) once per call. Vercel Cron calls it with
// "Authorization: Bearer <CRON_SECRET>"; anything else is refused.
import { boot, missingSettings, sendNotReady } from './_boot.mjs';

export default async function handler(req, res) {
  const { cronSecretOk } = await import('../packages/core/dist/server/services/jobs/cron-endpoint.js');
  if (!cronSecretOk(req.headers.authorization, process.env.CRON_SECRET)) {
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
    const { runCronCycle } = await import('../packages/core/dist/server/services/jobs/cron-endpoint.js');
    await runCronCycle(db);
    res.statusCode = 200;
    res.end('ok');
  } catch (err) {
    console.error('Mayo cron run failed:', err);
    res.statusCode = 500;
    res.end('Cron run failed. See the function log.');
  }
}
