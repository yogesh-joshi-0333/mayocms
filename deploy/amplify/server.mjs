// Runs Mayo on AWS Amplify Gen 3 with its managed Postgres. The disk is read-only except the temp folder, so
// shortcut: uploads and uploaded themes/plugins are lost when an instance stops, set the S3_* storage to keep them.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseConnector } from '@aws-amplifygen3/db-js';

const core = './node_modules/mayocms/dist/server';
let ready;

async function start() {
  const env = process.env;
  const db = await createDatabaseConnector().pgConfig();
  // The database password is a short-lived token: pg asks for a fresh one for each new connection.
  const pg = createRequire(new URL('./node_modules/mayocms/package.json', import.meta.url))('pg');
  pg.defaults.password = db.password;
  const url = new URL(`postgres://${db.host}:${db.port}/${encodeURIComponent(db.database)}`);
  url.username = encodeURIComponent(db.user);
  url.searchParams.set('sslmode', 'verify-full');
  env.DATABASE_URL = url.href;
  env.DATABASE_CLIENT = 'postgres';
  env.MAYO_EXPERIMENTAL_POSTGRES ??= '1';
  env.MAYO_SHARED_STATE ??= 'db';
  env.MAYO_SITE_DIR ??= join(tmpdir(), 'mayo');
  env.NODE_ENV = 'production';

  const [{ createApp }, { loadEnvConfig }, { loadSiteConfig }, { getDatabase }, { runDialectMigrations }, { createLogger }, { getSiteDir }, { restoreInstalledMarker }] =
    await Promise.all(
      ['app', 'config/env', 'config/site-config', 'db/client', 'db/migrate', 'logger', 'config/paths', 'services/installer/health-check'].map((m) => import(`${core}/${m}.js`))
    );
  await loadSiteConfig(getSiteDir());
  const config = loadEnvConfig(true);
  await runDialectMigrations(getDatabase(config.DATABASE_PATH));
  const mayo = await createApp({ logger: createLogger() });
  return async (req, res) => {
    // Amplify runs several instances, and setup ran on only one: the others learn it from the database.
    await restoreInstalledMarker(getSiteDir());
    mayo(req, res);
  };
}

// A failed start is tried again on the next request.
const app = () => (ready ??= start().catch((err) => { ready = undefined; throw err; }));

createServer(async (req, res) => {
  try {
    // Without a setup code from the owner, a fresh site could never be claimed safely.
    if (!process.env.MAYO_SETUP_TOKEN || !process.env.MAYO_SECRET_KEY) throw new Error('Set MAYO_SETUP_TOKEN and MAYO_SECRET_KEY');
    await (await app())(req, res);
  } catch (err) {
    console.error('Mayo could not start:', err);
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Mayo is not ready yet. The reason is in the Amplify runtime log.');
  }
}).listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
