// Starts Mayo inside a Vercel Function (shared by api/index.mjs and api/cron.mjs; files starting with "_" are not
// served). A function has no port to listen on, no timers and no lasting disk, so this does the start-up steps of the
// normal server without them: the database must be a real server (Postgres or MySQL), uploads need S3-compatible
// storage, and scheduled work runs from Vercel Cron (api/cron.mjs).
import { randomBytes } from 'node:crypto';

/**
 * What is missing for a working site, in words the person deploying can act on. Empty when all is set.
 * The setup code is not needed here: a site set up beforehand (the usual way: run setup once on your own computer
 * against the same database) is already installed, and setting up on the function itself is a second, optional way.
 */
export function missingSettings(env = process.env) {
  const missing = [];
  if (!env.DATABASE_URL && env.MAYO_DEMO !== '1') {
    missing.push('DATABASE_URL: a Postgres or MySQL connection string (SQLite cannot work here: a function keeps no files).');
  }
  return missing;
}

function configure(env = process.env) {
  env.MAYO_SITE_DIR ??= '/tmp/mayo';
  if (env.DATABASE_URL) {
    env.DATABASE_CLIENT ??= /^mysql/i.test(env.DATABASE_URL) ? 'mysql' : 'postgres';
    env.MAYO_EXPERIMENTAL_POSTGRES ??= '1';
    env.MAYO_EXPERIMENTAL_MYSQL ??= '1';
  } else {
    env.DATABASE_PATH ??= '/tmp/mayo/data/mayo.db'; // MAYO_DEMO=1 only: lost whenever the function goes idle
  }
  // No setup code given: set up on your own computer first. A random code nobody knows keeps /setup shut meanwhile.
  env.MAYO_SETUP_TOKEN ||= randomBytes(16).toString('hex');
  if (!env.SITE_URL && env.VERCEL_PROJECT_PRODUCTION_URL) env.SITE_URL = `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
}

let ready;

/** Boots once per function instance; a failed boot is tried again on the next request. */
export function boot() {
  ready ??= (async () => {
    configure();
    const core = '../packages/core/dist/server';
    const [{ createApp }, { loadEnvConfig }, { loadSiteConfig }, { getDatabase }, { runDialectMigrations }, { createLogger }, { getSiteDir }] =
      await Promise.all([
        import(`${core}/app.js`),
        import(`${core}/config/env.js`),
        import(`${core}/config/site-config.js`),
        import(`${core}/db/client.js`),
        import(`${core}/db/migrate.js`),
        import(`${core}/logger.js`),
        import(`${core}/config/paths.js`),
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
