// SPIKE: runs Mayo's Express app as one Vercel Function. The normal server (startServer) also runs timers and
// listens on a port; a function has neither, so this does the same startup steps without them.
// Needs: DATABASE_URL (Postgres). Files on the function disk (/tmp) do not last: uploads and uploaded themes need
// external storage, and scheduled work needs Vercel Cron.
process.env.MAYO_SITE_DIR ??= '/tmp/mayo';
// With a DATABASE_URL (Postgres) data lasts. Without one this is a DEMO: a file database in /tmp that is lost when the
// function goes idle.
if (process.env.DATABASE_URL) {
  process.env.DATABASE_CLIENT ??= 'postgres';
  process.env.MAYO_EXPERIMENTAL_POSTGRES ??= '1';
} else {
  process.env.DATABASE_PATH ??= '/tmp/mayo/data/mayo.db';
}
process.env.MAYO_SETUP_TOKEN ??= 'DEMO-0000-0000-0000';
if (!process.env.SITE_URL && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
  process.env.SITE_URL = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
}

let ready;
async function boot() {
  const core = '../packages/core/dist/server';
  let step = 'import modules';
  try {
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
    step = 'load site config';
    await loadSiteConfig(getSiteDir());
    step = 'read environment';
    const env = loadEnvConfig(true);
    step = 'run migrations';
    await runDialectMigrations(getDatabase(env.DATABASE_PATH));
    step = 'create app';
    return await createApp({ logger: createLogger() });
  } catch (err) {
    err.message = `[step: ${step}] ${err.message}`; // SPIKE
    throw err;
  }
}

export default async function handler(req, res) {
  ready ??= boot().catch((err) => {
    ready = undefined; // try again on the next request
    throw err;
  });
  try {
    (await ready)(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'text/plain');
    console.error(err);
    res.end(`Mayo could not start: ${err instanceof Error ? err.stack : String(err)}`); // SPIKE: the stack is shown to find problems
  }
}
