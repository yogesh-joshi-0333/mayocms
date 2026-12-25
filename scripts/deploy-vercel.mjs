#!/usr/bin/env node
// Puts Mayo on Vercel with one command, using YOUR signed-in Vercel command line tool (run `vercel login` first).
// Usage: node scripts/deploy-vercel.mjs [project-name]
// It links the project, adds the Neon database and the Blob store when they are missing, makes the three secrets
// (MAYO_SETUP_TOKEN, CRON_SECRET, MAYO_SECRET_KEY) BEFORE the first deployment, and sends them to Vercel on standard
// input: never as an argument, never in a file. Running it again changes nothing that already exists, and never
// replaces an existing MAYO_SECRET_KEY (that would lock out the encrypted data and the added themes and plugins).
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const has = (names, ...wanted) => wanted.some((w) => names.has(w));
const secret = () => randomBytes(32).toString('hex');

/** Names of the production variables, from the plain table `vercel env ls` prints. */
export function parseEnvNames(text) {
  return new Set([...text.matchAll(/^\s*([A-Z][A-Z0-9_]+)\s/gm)].map((m) => m[1]));
}

/**
 * @param {(args: string[], options?: { input?: string }) => { code: number; stdout: string }} run runs the Vercel tool
 * @param {{ project?: string; log?: (line: string) => void; makeSecret?: () => string }} options
 */
export function deployVercel(run, { project = 'my-mayo-site', log = console.log, makeSecret = secret } = {}) {
  const must = (args, options) => {
    const r = run(args, options);
    if (r.code !== 0) throw new Error(`"vercel ${args.slice(0, 2).join(' ')}" failed. Run it by hand to see why.`);
    return r;
  };
  let changed = false;
  const who = run(['whoami']);
  if (who.code !== 0) throw new Error('Not signed in. Run "vercel login" first, then run this again.');

  must(['link', '--yes', '--project', project]);
  log(`Linked project "${project}".`);

  let names = parseEnvNames(must(['env', 'ls', '--environment', 'production']).stdout);
  if (!has(names, 'DATABASE_URL', 'POSTGRES_URL', 'MYSQL_URL')) {
    must(['integration', 'add', 'neon', '--name', `${project}-db`]);
    log('Added the Neon database.');
    changed = true;
  }
  if (!has(names, 'BLOB_READ_WRITE_TOKEN', 'BLOB_STORE_ID')) {
    must(['blob', 'create-store', `${project}-files`, '--access', 'public', '--yes']);
    log('Added the Blob store.');
    changed = true;
  }
  if (changed) names = parseEnvNames(must(['env', 'ls', '--environment', 'production']).stdout);

  let setupCode = '';
  for (const name of ['MAYO_SETUP_TOKEN', 'CRON_SECRET', 'MAYO_SECRET_KEY']) {
    if (names.has(name)) continue; // never replace: a new MAYO_SECRET_KEY would lock out what the old one encrypted
    const value = makeSecret();
    if (name === 'MAYO_SETUP_TOKEN') setupCode = value;
    must(['env', 'add', name, '--environment', 'production', '--sensitive'], { input: value });
    log(`Made ${name}.`);
    changed = true;
  }

  if (!changed) {
    log('Everything already exists: nothing changed. (Run "vercel deploy --prod" to publish a new version.)');
    return { changed: false, address: '', setupCode: '' };
  }
  const out = must(['deploy', '--prod', '--yes']).stdout.trim().split('\n').pop() ?? '';
  const address = /https?:\/\/\S+/.exec(out)?.[0] ?? out;
  log(`Your site is at ${address}`);
  if (setupCode) log(`Setup code (shown once, write it down; open ${address}/setup): ${setupCode}`);
  else log('The setup code was made earlier: see MAYO_SETUP_TOKEN in the Vercel project settings.');
  return { changed: true, address, setupCode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = (args, { input } = {}) => {
    const r = spawnSync('vercel', args, { input, encoding: 'utf8', stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'inherit'] });
    return { code: r.status ?? 1, stdout: r.stdout ?? '' };
  };
  try {
    deployVercel(run, { project: process.argv[2] });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
