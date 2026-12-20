// Mayo's website, admin and API as one Vercel Function.
import { boot, missingSettings, sendNotReady } from './_boot.mjs';

export default async function handler(req, res) {
  const missing = missingSettings();
  if (missing.length > 0) {
    sendNotReady(res, ['Add these in Vercel → Project → Settings → Environment Variables, then redeploy:', '', ...missing.map((m) => `  - ${m}`)]);
    return;
  }
  try {
    const { app } = await boot();
    app(req, res);
  } catch (err) {
    console.error('Mayo could not start:', err); // the full error stays in the function log, not on the page
    sendNotReady(res, ['It could not start. Open Vercel → Project → Logs for the reason (a wrong DATABASE_URL is the usual one).']);
  }
}
