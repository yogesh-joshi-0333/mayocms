/**
 * Vitest setup file. With DATABASE_CLIENT=postgres|mysql and DATABASE_URL set (`npm run test:postgres`,
 * `npm run test:mysql`), every test file and every `createApp()` on a new site folder gets its own empty
 * database `fs_*`, created next to DATABASE_URL's and dropped after the file. On SQLite it does nothing.
 * The DATABASE_URL user needs CREATE DATABASE / DROP DATABASE.
 */
import { afterAll, vi } from 'vitest';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { closeDatabase } from '../../src/server/db/client.js';

const baseUrl = process.env.DATABASE_URL;
const created: string[] = [];
let lastSite: string | undefined;

function serverClient(): 'postgres' | 'mysql' | null {
  const client = process.env.DATABASE_CLIENT;
  return (client === 'postgres' || client === 'mysql') && baseUrl ? client : null;
}

async function adminQuery(client: 'postgres' | 'mysql', text: string): Promise<void> {
  const url = new URL(baseUrl!);
  if (client === 'mysql') {
    url.protocol = 'mysql:';
    url.pathname = '/';
    const c = await mysql.createConnection({ uri: url.href });
    await c.query(text).finally(() => c.end());
    return;
  }
  const c = new pg.Client({ connectionString: url.href });
  await c.connect();
  await c.query(text).finally(() => c.end());
}

/** Creates an empty database and points DATABASE_URL at it. */
async function freshDatabase(): Promise<void> {
  const client = serverClient();
  if (!client) return;
  const name = `fs_${process.pid}_${Date.now().toString(36)}_${created.length}`;
  await adminQuery(client, `CREATE DATABASE ${name}`);
  created.push(name);
  const url = new URL(baseUrl!);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
}

// Every createApp() on a site folder not seen before starts on an empty database, like a new SQLite file;
// a second createApp() on the same folder (a restart) keeps it.
vi.mock('../../src/server/app.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../src/server/app.js')>();
  return {
    ...mod,
    createApp: async (...args: Parameters<typeof mod.createApp>) => {
      const site = process.env.MAYO_SITE_DIR;
      if (serverClient() && site !== lastSite) {
        lastSite = site;
        closeDatabase();
        await freshDatabase();
      }
      return mod.createApp(...args);
    },
  };
});

// Setup needs the one-time setup code (services/installer/setup-token.ts). Test sites use a fixed one, and setup
// requests carry it unless they set the header themselves (tests/integration/setup-token.test.ts checks the real
// code from data/setup-token after removing this variable).
process.env.MAYO_SETUP_TOKEN ??= 'TEST-SETUP-CODE-0000';
if (!(globalThis.fetch as { mayoSetupShim?: boolean }).mayoSetupShim) {
  const realFetch = globalThis.fetch;
  const withSetupCode = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const token = process.env.MAYO_SETUP_TOKEN;
    if (token && /\/api\/v1\/setup\/(install|test-db|test-mail|logo)\b/.test(url)) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has('x-mayo-setup-token')) headers.set('x-mayo-setup-token', token);
      return realFetch(input, { ...init, headers });
    }
    return realFetch(input, init);
  }) as typeof fetch & { mayoSetupShim?: boolean };
  withSetupCode.mayoSetupShim = true;
  globalThis.fetch = withSetupCode;
}

// Register the hook before the top-level await below: after an await Vitest can lose track of the
// current suite ("failed to find the current suite", random).
const fileClient = serverClient();

afterAll(async () => {
  const client = fileClient;
  closeDatabase();
  if (baseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = baseUrl;
  if (!client) return;
  for (const name of created) {
    await adminQuery(client, `DROP DATABASE IF EXISTS ${name}${client === 'postgres' ? ' WITH (FORCE)' : ''}`).catch(() => undefined);
  }
});

// Code that opens the database without createApp() (CLI, services) gets the file's own database.
await freshDatabase();
