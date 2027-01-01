/**
 * The database address under the names hosts use (HO12). `DATABASE_URL` wins; then the names the common
 * providers set when a database is connected to a project. Only the NAME is ever logged, never the value.
 * Pooled addresses come first: a serverless function opens many short connections. (Keep `api/_boot.mjs` in step;
 * a unit test compares the two lists.)
 */
export const DATABASE_URL_NAMES = ['DATABASE_URL', 'POSTGRES_URL', 'MYSQL_URL'] as const;

type Env = Record<string, string | undefined>;

/** The first non-empty address and the name it came from, or null. */
export function findDatabaseUrl(env: Env = process.env): { name: string; value: string } | null {
  for (const name of DATABASE_URL_NAMES) {
    const value = env[name]?.trim();
    if (value) return { name, value };
  }
  return null;
}

/** Copies a provider-named address into `DATABASE_URL`. Returns the name that was used when it had to copy. */
export function applyDatabaseUrlAlias(env: Env = process.env): string | null {
  if (env.DATABASE_URL?.trim()) return null;
  const found = findDatabaseUrl(env);
  if (!found) return null;
  env.DATABASE_URL = found.value;
  return found.name;
}

/** A connection error in plain words, with what to do. Never repeats the address or the password. */
export function explainDatabaseError(err: unknown): string {
  return knownDatabaseError(err) ?? 'Mayo could not connect to the database. Check the connection string.';
}

/** The same for an error that may be something else: null when it is not one of the known connection errors. */
export function knownDatabaseError(err: unknown): string | null {
  // The reason can sit inside a failed query, or in a list when a host name has several addresses.
  const all: unknown[] = [];
  for (let e = err as { cause?: unknown; errors?: unknown[] } | null | undefined; e && all.length < 6; e = (e.errors?.[0] ?? e.cause) as typeof e) all.push(e);
  const code = all.map((e) => (e as { code?: unknown }).code ?? '').join(' ');
  const text = all.map((e) => String((e as { message?: unknown }).message ?? e)).join(' ');
  const has = (re: RegExp): boolean => re.test(text) || re.test(code);
  if (has(/password authentication failed|Access denied for user|ER_ACCESS_DENIED|28P01|28000/i)) {
    return 'The database refused the user name or password. Copy the connection string again from the database page.';
  }
  if (has(/ENOTFOUND|EAI_AGAIN|getaddrinfo/i)) {
    return 'The database host name is not known. Check the host part of the connection string for a typo.';
  }
  if (has(/ECONNREFUSED/i)) {
    return 'Nothing answered at the database address. Check the host and port, and that the database is running.';
  }
  if (has(/ETIMEDOUT|timeout|timed out/i)) {
    return 'The database did not answer in time. It may be asleep (free plans pause): open it once in the provider page and try again.';
  }
  if (has(/SSL|TLS|no pg_hba\.conf entry|self.signed|certificate/i)) {
    return 'The database needs a secure connection. Add ?sslmode=require to the end of the connection string.';
  }
  if (has(/permission denied|CREATE command denied|42501|ER_TABLEACCESS_DENIED|ER_DBACCESS_DENIED/i)) {
    return 'The database user may not create tables. Use the owner user of the database, or give this user the right to create tables.';
  }
  if (has(/does not exist|Unknown database|3D000|ER_BAD_DB_ERROR/i)) {
    return 'The database name in the connection string does not exist. Create it, or correct the name.';
  }
  if (has(/terminated unexpectedly|closed the connection|PROTOCOL_CONNECTION_LOST|ECONNRESET/i)) {
    return 'Something at the database address closed the connection. Check that the host and port belong to the database.';
  }
  return null;
}

/** True on hosts whose disk is lost between runs (Vercel, AWS Lambda/Amplify), where SQLite cannot work. */
export function hostKeepsNoFiles(env: Env = process.env): boolean {
  return Boolean(env.VERCEL || env.AWS_LAMBDA_FUNCTION_NAME);
}

export const SQLITE_NOT_HERE =
  'SQLite cannot be used on this host: its files are lost when the site restarts. Choose PostgreSQL or MySQL (a free Neon database works).';
