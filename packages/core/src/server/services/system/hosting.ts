/**
 * @module services/system/hosting.ts
 * @description What this host can do (HO5) and what is missing to run well here (HO13). One function feeds the admin,
 * `mayo doctor` and the setup page. Never returns a value of a setting, only its name.
 */

export interface HostingCapabilities {
  /** The disk is not kept between deployments (serverless, or packages kept in the database). */
  diskless: boolean;
  updates: { available: boolean; reason?: string };
  localBackups: { available: boolean; reason?: string };
  themeBuilding: { available: boolean; reason?: string };
  addedPackages: { available: boolean; reason?: string };
  docsUrl: string;
}

export interface HostingCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  /** The setting to change, when there is one. Never its value. */
  setting?: string;
}

type Env = Record<string, string | undefined>;

const DOCS_URL = 'https://mayo.devyogesh.com/docs/deploy/';
const NEW_DEPLOY = 'Set it in your host\'s settings, then deploy again so it takes effect.';

export const isDiskless = (env: Env = process.env): boolean => env.MAYO_PACKAGES_READONLY === '1' || env.MAYO_PACKAGES_STORE === 'db';

/**
 * The environment the checks should judge: host-only names (CRON_SECRET, MAYO_SECRET_KEY)
 * from the process, everything Mayo configures from the effective config, so a value saved
 * in Admin → Settings counts exactly like one set by the host. Values are only ever read
 * for presence and shape here; checks return names and statuses, never values.
 */
export function effectiveHostingEnv(processEnv: Env, config: Record<string, unknown>): Env {
  const env: Env = { ...processEnv };
  for (const [key, value] of Object.entries(config)) {
    if (value !== undefined && value !== null) env[key] = String(value);
  }
  return env;
}

export function getCapabilities(env: Env = process.env, opts: { supervised?: boolean } = {}): HostingCapabilities {
  const diskless = isDiskless(env);
  const supervised = opts.supervised ?? env.MAYO_SUPERVISED === '1';
  const noDisk = 'This host does not keep files between deployments.';
  const usesDbServer = Boolean(env.DATABASE_URL);
  return {
    diskless,
    updates: diskless ? { available: false, reason: `${noDisk} Deploy a new version from your host instead.` }
      : supervised ? { available: true } : { available: false, reason: 'This site is not started by the Mayo supervisor. Run mayo update on the server.' },
    localBackups: diskless ? { available: false, reason: `${noDisk} Use your database provider's backups.` }
      : usesDbServer ? { available: false, reason: 'The database is on a server. Use your database provider\'s backups.' } : { available: true },
    themeBuilding: diskless ? { available: false, reason: `${noDisk} Build the theme on your computer and upload the package.` } : { available: true },
    addedPackages: env.MAYO_PACKAGES_STORE === 'db' ? { available: true }
      : env.MAYO_PACKAGES_READONLY === '1' ? { available: false, reason: 'Needs MAYO_SECRET_KEY (32+ characters) and a database address so packages can be kept in the database.' } : { available: true },
    docsUrl: DOCS_URL,
  };
}

const has = (v: string | undefined, min = 1): boolean => (v ?? '').trim().length >= min;

export function getHostingChecks(env: Env = process.env, opts: { twoFactorOn?: boolean } = {}): HostingCheck[] {
  const checks: HostingCheck[] = [];
  const diskless = isDiskless(env);
  const add = (name: string, status: HostingCheck['status'], detail: string, setting?: string) => checks.push({ name, status, detail, ...(setting ? { setting } : {}) });

  const dbClient = (env.DATABASE_CLIENT ?? '').trim();
  if ((dbClient === 'postgres' || dbClient === 'mysql') && !has(env.DATABASE_URL)) {
    add('database', 'fail', `The database is set to ${dbClient} but no database address is set. ${NEW_DEPLOY}`, 'DATABASE_URL');
  } else if (has(env.DATABASE_URL) && !/^(postgres(ql)?|mysql|mariadb):\/\//.test(env.DATABASE_URL!.trim())) {
    add('database', 'fail', 'The database address does not start with postgres:// or mysql://, so Mayo cannot use it.', 'DATABASE_URL');
  } else if (has(env.DATABASE_URL)) add('database', 'ok', 'A database address is set.');
  else if (diskless) add('database', 'fail', `No database address. SQLite cannot work here. ${NEW_DEPLOY}`, 'DATABASE_URL');
  else add('database', 'ok', 'Using the SQLite file on this server.');

  if (env.MAYO_PACKAGES_STORE === 'db') add('added packages', 'ok', 'Themes and plugins are kept in the database.');
  else if (env.MAYO_PACKAGES_READONLY === '1') add('added packages', 'warn', `Added themes and plugins are refused until packages are kept in the database. ${NEW_DEPLOY}`, 'MAYO_PACKAGES_STORE');
  else add('added packages', 'ok', 'Themes and plugins are kept on disk.');

  const provider = (env.STORAGE_PROVIDER ?? 'local').trim() || 'local';
  if (!['local', 's3', 'vercel-blob'].includes(provider)) {
    add('uploads', 'fail', 'The uploads setting names a storage kind Mayo does not know. Use local, s3 or vercel-blob.', 'STORAGE_PROVIDER');
  } else if (provider === 'local' && diskless) add('uploads', 'fail', `Uploads would be lost: the disk is not kept. Connect object storage. ${NEW_DEPLOY}`, 'STORAGE_PROVIDER');
  else if (provider === 'vercel-blob' && !has(env.BLOB_STORE_ID)) {
    add('uploads', 'fail', 'Uploads are set to Vercel Blob but no Blob store is connected to this project.', 'BLOB_STORE_ID');
  } else if (provider === 's3') {
    const missing = [
      ['S3_ENDPOINT', env.S3_ENDPOINT], ['S3_BUCKET', env.S3_BUCKET],
      ['S3_ACCESS_KEY_ID', env.S3_ACCESS_KEY_ID], ['S3_SECRET_ACCESS_KEY', env.S3_SECRET_ACCESS_KEY],
    ].filter(([, v]) => !has(v)).map(([k]) => k);
    if (missing.length) add('uploads', 'fail', `Cloud storage is chosen but ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set, so uploads will fail.`, missing[0]);
    else add('uploads', 'ok', 'Uploads go to cloud storage.');
  } else add('uploads', 'ok', provider === 'local' ? 'Uploads are kept on this server.' : 'Uploads go to Vercel Blob.');

  if (has(env.BACKUP_S3_BUCKET)) {
    // The server trims these values before use, so doctor must judge the
    // trimmed names too, or stray spaces hide the public-bucket mistake.
    if (env.BACKUP_S3_BUCKET!.trim() === (env.S3_BUCKET ?? '').trim() && has(env.S3_BUCKET)) {
      add('backup storage', 'fail', 'Backups go to the public media bucket. Use a different, private bucket: backups hold account data.', 'BACKUP_S3_BUCKET');
    } else if (!has(env.S3_ENDPOINT) || !has(env.S3_ACCESS_KEY_ID) || !has(env.S3_SECRET_ACCESS_KEY)) {
      add('backup storage', 'fail', 'A backup bucket is set but the storage endpoint or keys are missing, so the off-site backup copy will fail.', 'S3_ENDPOINT');
    } else add('backup storage', 'ok', 'Scheduled backups are also copied to a private bucket.');
  }

  if (!has(env.SMTP_HOST)) {
    add('email', 'warn', 'Email is not set up, so password resets and notifications will not arrive.', 'SMTP_HOST');
  } else if (!has(env.SMTP_FROM) || env.SMTP_FROM!.trim().toLowerCase() === 'noreply@yourdomain.com') {
    add('email', 'fail', 'A mail server is set but the sender address is still the example one. Enter your own sender address.', 'SMTP_FROM');
  } else if (has(env.SMTP_USER) !== has(env.SMTP_PASS)) {
    add('email', 'warn', 'Only one of the mail username and password is set. Most providers need both.', has(env.SMTP_USER) ? 'SMTP_PASS' : 'SMTP_USER');
  } else if ((env.SMTP_PORT ?? '').trim() === '25') {
    add('email', 'warn', 'Mail port 25 is blocked by many hosts. Most providers use 587 or 465.', 'SMTP_PORT');
  } else add('email', 'ok', 'Email sending is set up.');

  if (has(env.MAYO_SECRET_KEY, 32)) add('secret key', 'ok', 'A secret key is set.');
  else add('secret key', diskless || opts.twoFactorOn ? 'fail' : 'warn', `No secret key of 32+ characters. Two-factor sign-in and kept packages need it. ${NEW_DEPLOY}`, 'MAYO_SECRET_KEY');

  if (opts.twoFactorOn && !has(env.MAYO_SECRET_KEY, 32)) {
    add('two-factor sign-in', 'fail', `Two-factor sign-in is on but the secret key is missing: codes cannot be kept safely. ${NEW_DEPLOY}`, 'MAYO_SECRET_KEY');
  }

  if (has(env.CRON_SECRET, 16)) add('scheduled jobs', 'ok', 'The scheduled-jobs web address is on.');
  else if (has(env.CRON_SECRET)) add('scheduled jobs', 'warn', 'The scheduled-jobs secret is shorter than 16 characters, so the web address stays off.', 'CRON_SECRET');
  else if (diskless) add('scheduled jobs', 'warn', `Scheduled posts and jobs do not run until a scheduler calls the web address. ${NEW_DEPLOY}`, 'CRON_SECRET');
  else add('scheduled jobs', 'ok', 'Jobs run inside the server.');

  if (has(env.METRICS_TOKEN) && !has(env.METRICS_TOKEN, 16)) {
    add('metrics', 'warn', 'The metrics token is shorter than 16 characters, so the metrics address stays off.', 'METRICS_TOKEN');
  }
  if (has(env.CORS_ORIGIN) && !env.CORS_ORIGIN!.split(',').every((part) => /^https?:\/\/[^\s/]+\/?$/.test(part.trim()))) {
    add('api access', 'warn', 'An address in the list of other websites that may use the API is not a full address like https://app.example.com, so it is ignored.', 'CORS_ORIGIN');
  }
  if (has(env.TRUST_PROXY) && !['true', 'false'].includes(env.TRUST_PROXY!.trim()) && !/^\d$/.test(env.TRUST_PROXY!.trim())
      && !env.TRUST_PROXY!.split(',').every((part) => /^[0-9a-fA-F.:]+(\/\d{1,3})?$/.test(part.trim()))) {
    add('proxy', 'warn', 'The proxy setting is not a number from 0 to 9 or a list of proxy addresses, so visitor addresses may be wrong.', 'TRUST_PROXY');
  }

  const site = (env.SITE_URL ?? '').trim();
  let siteUrl: URL | null = null;
  try { siteUrl = site ? new URL(site) : null; } catch { siteUrl = null; }
  if (site && (!siteUrl || !['http:', 'https:'].includes(siteUrl.protocol) || siteUrl.username || siteUrl.password)) {
    add('site address', 'fail', 'The site address is not a full address like https://example.com, so links in emails, feeds and the sitemap will be wrong.', 'SITE_URL');
  } else if (siteUrl && siteUrl.pathname !== '/' && siteUrl.pathname !== '') {
    add('site address', 'warn', 'The site address has a page path at the end. Enter only the address, like https://example.com.', 'SITE_URL');
  } else if (!site || /localhost|127\.0\.0\.1/.test(site)) add('site address', env.NODE_ENV === 'production' ? 'warn' : 'ok', `The site address is not set to your real domain. ${NEW_DEPLOY}`, 'SITE_URL');
  else add('site address', 'ok', 'The site address is set.');

  if (env.NODE_ENV !== 'production' && siteUrl && !/localhost|127\.0\.0\.1|\[::1\]/.test(site)) {
    add('production mode', 'warn', 'This looks like a live site but production mode is off, so errors may show more detail than they should.', 'NODE_ENV');
  }

  if (env.NODE_ENV === 'production' && site.startsWith('http://') && !/localhost|127\.0\.0\.1/.test(site)) {
    add('https', 'warn', `The site address uses http://. Use https:// so sign-in cookies are protected. ${NEW_DEPLOY}`, 'SITE_URL');
  }
  return checks;
}
