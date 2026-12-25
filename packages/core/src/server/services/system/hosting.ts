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

  if (has(env.DATABASE_URL)) add('database', 'ok', 'A database address is set.');
  else if (diskless) add('database', 'fail', `No database address. SQLite cannot work here. ${NEW_DEPLOY}`, 'DATABASE_URL');
  else add('database', 'ok', 'Using the SQLite file on this server.');

  if (env.MAYO_PACKAGES_STORE === 'db') add('added packages', 'ok', 'Themes and plugins are kept in the database.');
  else if (env.MAYO_PACKAGES_READONLY === '1') add('added packages', 'warn', `Added themes and plugins are refused until packages are kept in the database. ${NEW_DEPLOY}`, 'MAYO_PACKAGES_STORE');
  else add('added packages', 'ok', 'Themes and plugins are kept on disk.');

  const provider = env.STORAGE_PROVIDER ?? 'local';
  if (provider === 'local' && diskless) add('uploads', 'fail', `Uploads would be lost: the disk is not kept. Connect object storage. ${NEW_DEPLOY}`, 'STORAGE_PROVIDER');
  else add('uploads', 'ok', `Uploads go to ${provider}.`);

  if (has(env.MAYO_SECRET_KEY, 32)) add('secret key', 'ok', 'A secret key is set.');
  else add('secret key', diskless || opts.twoFactorOn ? 'fail' : 'warn', `No secret key of 32+ characters. Two-factor sign-in and kept packages need it. ${NEW_DEPLOY}`, 'MAYO_SECRET_KEY');

  if (opts.twoFactorOn && !has(env.MAYO_SECRET_KEY, 32)) {
    add('two-factor sign-in', 'fail', `Two-factor sign-in is on but the secret key is missing: codes cannot be kept safely. ${NEW_DEPLOY}`, 'MAYO_SECRET_KEY');
  }

  if (has(env.CRON_SECRET, 16)) add('scheduled jobs', 'ok', 'The scheduled-jobs web address is on.');
  else if (diskless) add('scheduled jobs', 'warn', `Scheduled posts and jobs do not run until a scheduler calls the web address. ${NEW_DEPLOY}`, 'CRON_SECRET');
  else add('scheduled jobs', 'ok', 'Jobs run inside the server.');

  const site = (env.SITE_URL ?? '').trim();
  if (!site || /localhost|127\.0\.0\.1/.test(site)) add('site address', env.NODE_ENV === 'production' ? 'warn' : 'ok', `The site address is not set to your real domain. ${NEW_DEPLOY}`, 'SITE_URL');
  else add('site address', 'ok', 'The site address is set.');

  if (env.NODE_ENV === 'production' && site.startsWith('http://') && !/localhost|127\.0\.0\.1/.test(site)) {
    add('https', 'warn', `The site address uses http://. Use https:// so sign-in cookies are protected. ${NEW_DEPLOY}`, 'SITE_URL');
  }
  return checks;
}
