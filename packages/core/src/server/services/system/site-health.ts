/**
 * @module services/system/site-health.ts
 * @description Site health screen (P6): problems that stay hidden until something breaks. Each check has a status,
 * one sentence and the setting or docs page that fixes it. Never returns a value of a setting, only its name.
 */

export type SiteHealthStatus = 'ok' | 'warn' | 'fail';

export interface SiteHealthCheck {
  id: string;
  status: SiteHealthStatus;
  /** One sentence for the site owner. */
  message: string;
  /** The setting (env name) or docs page that fixes it. */
  fix?: string;
}

export interface SiteHealthInput {
  env: Record<string, string | undefined>;
  nodeVersion: string;
  diskless: boolean;
  emailConfigured: boolean;
  jobs: { pending: number; failed: number; dead: number } | null;
  /** ISO time of the newest backup, or null when there is none. */
  lastBackupAt: string | null;
  backupsAvailable: boolean;
  updateAvailable: boolean;
  /** Result of a `SELECT 1` against the database. Leave out to skip the check. */
  database?: { ok: boolean; latencyMs: number };
  now?: Date;
}

const DOCS = 'https://mayo.devyogesh.com/docs/';
const BACKUP_MAX_AGE_DAYS = 7;
const MIN_NODE_MAJOR = 20;

export function evaluateSiteHealth(i: SiteHealthInput): SiteHealthCheck[] {
  const out: SiteHealthCheck[] = [];
  const add = (id: string, status: SiteHealthStatus, message: string, fix?: string) => out.push({ id, status, message, ...(fix ? { fix } : {}) });
  const now = i.now ?? new Date();

  add('email', i.emailConfigured ? 'ok' : 'warn',
    i.emailConfigured ? 'Email sending is set up.' : 'Email is not set up, so password resets and notifications will not arrive.', i.emailConfigured ? undefined : 'SMTP_HOST');

  const url = (i.env.SITE_URL ?? '').trim();
  if (!url) add('site-url', 'warn', 'SITE_URL is not set, so links in emails and feeds may be wrong.', 'SITE_URL');
  else if (!/^https:\/\//i.test(url)) add('site-url', i.env.NODE_ENV === 'production' ? 'warn' : 'ok', 'SITE_URL does not start with https://, so visitors may see "not secure".', 'SITE_URL');
  else add('site-url', 'ok', 'SITE_URL uses HTTPS.');

  add('storage', i.diskless && !i.env.S3_ENDPOINT && !i.env.BLOB_STORE_ID ? 'fail' : 'ok',
    i.diskless && !i.env.S3_ENDPOINT && !i.env.BLOB_STORE_ID
      ? 'This host does not keep files between deployments, and no media storage is set. Uploads will be lost.'
      : 'Uploaded files are kept safely.',
    i.diskless && !i.env.S3_ENDPOINT && !i.env.BLOB_STORE_ID ? 'S3_ENDPOINT' : undefined);

  if (!i.jobs) add('jobs', 'fail', 'The job queue cannot be read.', `${DOCS}deploy/`);
  else if (i.jobs.dead > 0 || i.jobs.failed > 0) add('jobs', 'warn', `${i.jobs.failed + i.jobs.dead} background job(s) failed. Scheduled posts or emails may not have gone out.`, `${DOCS}admin/tools/`);
  else add('jobs', 'ok', 'Background jobs are running without failures.');

  if (!i.backupsAvailable) add('backup', 'ok', 'Backups are handled by your host or database provider.', `${DOCS}deploy/`);
  else if (!i.lastBackupAt) add('backup', 'warn', 'No backup has been made yet.', `${DOCS}admin/tools/`);
  else {
    const ageDays = (now.getTime() - new Date(i.lastBackupAt).getTime()) / 86_400_000;
    add('backup', ageDays > BACKUP_MAX_AGE_DAYS ? 'warn' : 'ok',
      ageDays > BACKUP_MAX_AGE_DAYS ? `The last backup is ${Math.floor(ageDays)} days old.` : 'A recent backup exists.', ageDays > BACKUP_MAX_AGE_DAYS ? `${DOCS}admin/tools/` : undefined);
  }

  if (i.database) {
    const d = i.database;
    if (!d.ok) add('database', 'fail', 'The database does not answer. Check that it is running and that the connection settings are right.', 'DATABASE_URL');
    else if (d.latencyMs > 500) add('database', 'warn', `The database answers slowly (${d.latencyMs} ms).`, 'DATABASE_POOL_MAX');
    else add('database', 'ok', `The database answers (${d.latencyMs} ms).`);
  }

  const major = Number(/^v?(\d+)/.exec(i.nodeVersion)?.[1] ?? 0);
  add('node', major >= MIN_NODE_MAJOR ? 'ok' : 'fail', major >= MIN_NODE_MAJOR ? `Node ${i.nodeVersion} is supported.` : `Node ${i.nodeVersion} is too old. Mayo needs Node ${MIN_NODE_MAJOR} or newer.`, major >= MIN_NODE_MAJOR ? undefined : `${DOCS}deploy/`);

  add('update', i.updateAvailable ? 'warn' : 'ok', i.updateAvailable ? 'A newer Mayo version is waiting.' : 'Mayo is up to date.', i.updateAvailable ? `${DOCS}admin/updates/` : undefined);

  const key = i.env.MAYO_SECRET_KEY ?? '';
  add('secret-key', key.length >= 32 ? 'ok' : key ? 'fail' : 'warn',
    key.length >= 32 ? 'The secret key is set.' : key ? 'MAYO_SECRET_KEY is shorter than 32 characters.' : 'MAYO_SECRET_KEY is not set, so stored API keys cannot be sealed.',
    key.length >= 32 ? undefined : 'MAYO_SECRET_KEY');

  return out;
}

export function summarizeSiteHealth(checks: SiteHealthCheck[]): { status: SiteHealthStatus; problems: number } {
  const problems = checks.filter((c) => c.status !== 'ok').length;
  return { status: checks.some((c) => c.status === 'fail') ? 'fail' : problems ? 'warn' : 'ok', problems };
}

