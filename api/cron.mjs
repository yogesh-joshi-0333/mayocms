// Runs Mayo's background work (scheduled posts, queued jobs) once per call. Vercel Cron calls it with
// "Authorization: Bearer <CRON_SECRET>"; anything else is refused.
import { timingSafeEqual } from 'node:crypto';
import { boot, missingSettings, sendNotReady } from './_boot.mjs';

function authorised(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = String(req.headers.authorization ?? '');
  const expected = `Bearer ${secret}`;
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

export default async function handler(req, res) {
  if (!authorised(req)) {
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
    const { runWorkerCycle } = await import('../packages/core/dist/server/services/jobs/job-queue.js');
    await runWorkerCycle(db, true);
    res.statusCode = 200;
    res.end('ok');
  } catch (err) {
    console.error('Mayo cron run failed:', err);
    res.statusCode = 500;
    res.end('Cron run failed. See the function log.');
  }
}
