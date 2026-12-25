// Starts Mayo inside a Vercel Function (shared by api/index.mjs and api/cron.mjs; files starting with "_" are not
// served). A function has no port to listen on, no timers and no lasting disk, so this does the start-up steps of the
// normal server without them: the database must be a real server (Postgres or MySQL), uploads need S3-compatible
// storage, and scheduled work runs from Vercel Cron (api/cron.mjs).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { applyPackagesStore } from '../deploy/packages-store.mjs';

// Names a host may give the database address, first wins (same list as packages/core/src/server/db/database-url.ts).
export const DATABASE_URL_NAMES = ['DATABASE_URL', 'POSTGRES_URL', 'MYSQL_URL'];

function useDatabaseUrlAlias(env) {
  if (env.DATABASE_URL?.trim()) return;
  const name = DATABASE_URL_NAMES.find((n) => env[n]?.trim());
  if (name) env.DATABASE_URL = env[name].trim();
}

/**
 * What is missing for a working site, in words the person deploying can act on. Empty when all is set.
 * The setup code is not needed here: a site set up beforehand (the usual way: run setup once on your own computer
 * against the same database) is already installed, and setting up on the function itself is a second, optional way.
 */
export function missingSettings(env = process.env) {
  const missing = [];
  useDatabaseUrlAlias(env);
  if (!env.DATABASE_URL && env.MAYO_DEMO !== '1') {
    missing.push('DATABASE_URL: a Postgres or MySQL connection string (SQLite cannot work here: a function keeps no files).');
  }
  return missing;
}

export function configure(env = process.env) {
  useDatabaseUrlAlias(env);
  env.MAYO_SITE_DIR ??= '/tmp/mayo';
  if (env.DATABASE_URL) {
    env.DATABASE_CLIENT ??= /^mysql/i.test(env.DATABASE_URL) ? 'mysql' : 'postgres';
    env.MAYO_EXPERIMENTAL_POSTGRES ??= '1';
    env.MAYO_EXPERIMENTAL_MYSQL ??= '1';
    env.MAYO_SHARED_STATE ??= 'db'; // Vercel runs several copies: sign-in limits and caches must be shared
  } else {
    env.DATABASE_PATH ??= '/tmp/mayo/data/mayo.db'; // MAYO_DEMO=1 only: lost whenever the function goes idle
  }
  if (env.BLOB_STORE_ID) env.STORAGE_PROVIDER ??= 'vercel-blob';
  // Added themes and plugins: kept in the database, signed with the secret key. Without a key they are refused.
  applyPackagesStore(env);
  env.TRUST_PROXY ??= '1'; // Vercel sets the visitor's address and https itself
  env.MAX_UPLOAD_SIZE_MB ??= '4'; // a function accepts at most 4.5 MB per request
  env.MAX_AUDIO_UPLOAD_SIZE_MB ??= '4';
  // The build made a setup code and kept only its hash (scripts/vercel-setup-code.mjs); the code is in the build log.
  if (!env.MAYO_SETUP_TOKEN && !env.MAYO_SETUP_TOKEN_SHA256) {
    try {
      env.MAYO_SETUP_TOKEN_SHA256 = readFileSync(new URL('../packages/core/dist/setup-code.sha256', import.meta.url), 'utf8').trim();
    } catch {
      // No build code: set up on your own computer first. A random code nobody knows keeps /setup shut meanwhile.
      env.MAYO_SETUP_TOKEN = randomBytes(16).toString('hex');
    }
  }
  if (!env.SITE_URL && env.VERCEL_PROJECT_PRODUCTION_URL) env.SITE_URL = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
}

let ready;

/** Boots once per function instance; a failed boot is tried again on the next request. */
export function boot() {
  ready ??= (async () => {
    configure();
    // Whole paths, not built from parts: Vercel reads them to find the files and packages the function needs.
    const [{ createApp }, { loadEnvConfig }, { loadSiteConfig }, { getDatabase }, { runDialectMigrations }, { createLogger }, { getSiteDir }] =
      await Promise.all([
        import('../packages/core/dist/server/app.js'),
        import('../packages/core/dist/server/config/env.js'),
        import('../packages/core/dist/server/config/site-config.js'),
        import('../packages/core/dist/server/db/client.js'),
        import('../packages/core/dist/server/db/migrate.js'),
        import('../packages/core/dist/server/logger.js'),
        import('../packages/core/dist/server/config/paths.js'),
      ]);
    await loadSiteConfig(getSiteDir());
    const env = loadEnvConfig(true);
    const connection = getDatabase(env.DATABASE_PATH);
    await runDialectMigrations(connection);
    const app = await createApp({ logger: createLogger() });
    return { app, db: connection.db };
  })().catch((err) => {
    ready = undefined;
    throw err;
  });
  return ready;
}

/** Plain-text answer for a deployment that is not set up yet or failed to start. Details go to the function log. */
export function sendNotReady(res, lines) {
  res.statusCode = 503;
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.end(['Mayo is not ready yet.', '', ...lines].join('\n'));
}
