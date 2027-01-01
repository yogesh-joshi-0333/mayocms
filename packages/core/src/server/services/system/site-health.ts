/**
 * @module services/system/site-health.ts
 * @description Site health screen (P6): problems that stay hidden until something breaks. Each check has a status,
 * one sentence and the setting or docs page that fixes it. Never returns a value of a setting, only its name.
 */

import { isSupportedNode } from '../shared/node-version.js';
import { BACKUP_FUTURE_TOLERANCE_MS } from './diagnostics.js';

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
  jobs: { pending: number; running?: number; failed: number; dead: number; stuck?: number; oldestPendingAgeSeconds?: number } | null;
  /** ISO time of the newest backup, or null when there is none. */
  lastBackupAt: string | null;
  backupsAvailable: boolean;
  updateAvailable: boolean;
  /** Result of a `SELECT 1` against the database. Leave out to skip the check. */
  database?: { ok: boolean; latencyMs: number };
  /** Planned page changes: total, past their time, and unable to apply. Leave out to skip. */
  scheduledChanges?: { total: number; overdue: number; broken: number };
  /** Hours between scheduled backups (0 = off). Leave out for the plain 7-day line. */
  backupIntervalHours?: number;
  /** Free/total bytes of the site volume. Leave out to skip the disk check. */
  disk?: { freeBytes: number; totalBytes: number } | null;
  maintenance?: { active: boolean; since: number | null; scheduledStartsAt: string | null };
  jobsPaused?: { paused: boolean; since: number | null; corrupt?: boolean };
  /** Owner's backup-age warning threshold in days (0 = never warn on age). Default 7. */
  backupAgeAlertDays?: number;
  /** Scheduler heartbeat; leave out on hosts where Mayo's own worker runs. */
  cron?: { status: 'never' | 'fresh' | 'stale'; ageSeconds: number | null; ok: boolean | null };
  now?: Date;
}

const DOCS = 'https://mayo.devyogesh.com/docs/';
const BACKUP_MAX_AGE_DAYS = 7;
export const DEFAULT_BACKUP_MAX_AGE_DAYS = BACKUP_MAX_AGE_DAYS;

export function evaluateSiteHealth(i: SiteHealthInput): SiteHealthCheck[] {
  const out: SiteHealthCheck[] = [];
  const add = (id: string, status: SiteHealthStatus, message: string, fix?: string) => out.push({ id, status, message, ...(fix ? { fix } : {}) });
  const now = i.now ?? new Date();

  add('email', i.emailConfigured ? 'ok' : 'warn',
    i.emailConfigured ? 'Email sending is set up.' : 'Email is not set up, so password resets and notifications will not arrive.', i.emailConfigured ? undefined : 'SMTP_HOST');

  const url = (i.env.SITE_URL ?? '').trim();
  if (!url) add('site-url', 'warn', 'The site address is not set, so links in emails and feeds may be wrong.', 'SITE_URL');
  else if (!/^https:\/\//i.test(url)) add('site-url', i.env.NODE_ENV === 'production' ? 'warn' : 'ok', 'The site address does not start with https://, so visitors may see "not secure".', 'SITE_URL');
  else add('site-url', 'ok', 'The site address uses HTTPS.');

  const provider = (i.env.STORAGE_PROVIDER ?? 'local').trim() || 'local';
  const storageBroken = (i.diskless && provider === 'local')
    || (provider === 's3' && (!i.env.S3_ENDPOINT || !i.env.S3_BUCKET || !i.env.S3_ACCESS_KEY_ID || !i.env.S3_SECRET_ACCESS_KEY))
    || (provider === 'vercel-blob' && !i.env.BLOB_STORE_ID)
    || !['local', 's3', 'vercel-blob'].includes(provider);
  add('storage', storageBroken ? 'fail' : 'ok',
    storageBroken
      ? i.diskless && provider === 'local'
        ? 'This host does not keep files between deployments, and no media storage is set. Uploads will be lost.'
        : 'File storage is chosen but not fully set up, so uploads will fail.'
      : 'Uploaded files are kept safely.',
    storageBroken ? 'STORAGE_PROVIDER' : undefined);

  if (!i.jobs) add('jobs', 'fail', 'The job queue cannot be read.', `${DOCS}deploy/`);
  else if ((i.jobs.stuck ?? 0) > 0) add('jobs', 'warn', `${i.jobs.stuck} background job(s) look stuck (running far longer than any job should). Recover them under Tools.`, `${DOCS}admin/tools/`);
  else if (i.jobs.dead > 0 || i.jobs.failed > 0) add('jobs', 'warn', `${i.jobs.failed + i.jobs.dead} background job(s) failed. Scheduled posts or emails may not have gone out.`, `${DOCS}admin/tools/`);
  else if ((i.jobs.oldestPendingAgeSeconds ?? 0) > 3600) add('jobs', 'warn', 'A background job has been waiting for over an hour. Scheduled posts or emails may be late; check that scheduled jobs are running.', 'CRON_SECRET');
  else if ((i.jobs.running ?? 0) > 0) add('jobs', 'ok', `${i.jobs.running} background job(s) running now, without failures.`);
  else add('jobs', 'ok', 'Background jobs are running without failures.');

  if (!i.backupsAvailable) add('backup', 'ok', 'Backups are handled by your host or database provider.', `${DOCS}deploy/`);
  else if (i.backupIntervalHours === 0) add('backup', 'ok', 'Scheduled backups are turned off in Settings; make backups by hand under Tools.');
  else if (!i.lastBackupAt) add('backup', 'warn', 'No backup has been made yet.', `${DOCS}admin/tools/`);
  else {
    const backupMs = Date.parse(i.lastBackupAt);
    const ageMs = now.getTime() - backupMs;
    const ageDays = ageMs / 86_400_000;
    const alertDays = i.backupAgeAlertDays ?? DEFAULT_BACKUP_MAX_AGE_DAYS;
    const intervalOverdue = (i.backupIntervalHours ?? 0) > 0 && ageDays * 24 > (i.backupIntervalHours ?? 0) * 2;
    const tooOld = intervalOverdue || (alertDays > 0 && ageDays > alertDays);
    if (!Number.isFinite(backupMs)) {
      add('backup', 'warn', 'The date of the last backup cannot be read, so its age is unknown. Make a backup under Tools.', `${DOCS}admin/tools/`);
    } else if (ageMs < -BACKUP_FUTURE_TOLERANCE_MS) {
      add('backup', 'warn', 'The last backup is dated in the future, so its age cannot be trusted. Check the server clock.', `${DOCS}admin/tools/`);
    } else {
      add('backup', tooOld ? 'warn' : 'ok',
        tooOld ? `The last backup is ${Math.floor(ageDays)} days old.` : 'A recent backup exists.', tooOld ? `${DOCS}admin/tools/` : undefined);
    }
  }

  if (i.database) {
    const d = i.database;
    if (!d.ok) add('database', 'fail', 'The database does not answer. Check that it is running and that the connection settings are right.', 'DATABASE_URL');
    else if (d.latencyMs > 500) add('database', 'warn', `The database answers slowly (${d.latencyMs} ms).`, 'DATABASE_POOL_MAX');
    else add('database', 'ok', `The database answers (${d.latencyMs} ms).`);
  }

  const nodeOk = isSupportedNode(i.nodeVersion);
  add('node', nodeOk ? 'ok' : 'fail', nodeOk ? `Node ${i.nodeVersion} is supported.` : `Node ${i.nodeVersion} is not supported. Mayo needs Node 24.11 or newer on the 24 line, or 26.13 or newer on the 26 line.`, nodeOk ? undefined : `${DOCS}deploy/`);

  add('update', i.updateAvailable ? 'warn' : 'ok', i.updateAvailable ? 'A newer Mayo version is waiting.' : 'Mayo is up to date.', i.updateAvailable ? `${DOCS}admin/updates/` : undefined);

  const key = i.env.MAYO_SECRET_KEY ?? '';
  add('secret-key', key.length >= 32 ? 'ok' : key ? 'fail' : 'warn',
    key.length >= 32 ? 'The secret key is set.' : key ? 'MAYO_SECRET_KEY is shorter than 32 characters.' : 'MAYO_SECRET_KEY is not set, so stored API keys cannot be sealed.',
    key.length >= 32 ? undefined : 'MAYO_SECRET_KEY');

  if (i.maintenance) {
    const m = i.maintenance;
    const ageHours = m.active && m.since ? (now.getTime() - m.since) / 3_600_000 : 0;
    if (m.active && ageHours > 24) {
      add('maintenance', 'warn', `Maintenance mode has been on for ${Math.floor(ageHours / 24)} day(s); visitors still see the holding page.`, `${DOCS}admin/tools/`);
    } else if (m.active) {
      add('maintenance', 'ok', 'Maintenance mode is on; visitors see the holding page.');
    } else if (m.scheduledStartsAt) {
      add('maintenance', 'ok', `Maintenance is planned for ${m.scheduledStartsAt}.`);
    } else {
      add('maintenance', 'ok', 'Maintenance mode is off.');
    }
  }

  if (i.scheduledChanges) {
    const sc = i.scheduledChanges;
    if (sc.overdue > 0 || sc.broken > 0) add('scheduled-changes', 'warn', `${sc.overdue} planned change(s) are past their time and ${sc.broken} cannot apply; check the posts they belong to.`, `${DOCS}admin/tools/`);
    else add('scheduled-changes', 'ok', sc.total > 0 ? `${sc.total} planned change(s) are waiting for their time.` : 'No planned changes are waiting.');
  }

  if (i.cron) {
    const c = i.cron;
    if (c.status === 'fresh' && c.ok !== false) add('cron', 'ok', 'Scheduled work is being triggered on time.');
    else if (c.status === 'never') add('cron', 'warn', 'Scheduled work has never been triggered; set up the cron call so scheduled posts and emails go out.', 'CRON_SECRET');
    else if (c.ok === false) add('cron', 'warn', 'The last scheduled-work trigger failed; check the cron call and its secret.', 'CRON_SECRET');
    else add('cron', 'warn', 'Scheduled work has not been triggered for a while; scheduled posts and emails may be late.', 'CRON_SECRET');
  }

  if (i.disk) {
    const freeRatio = i.disk.totalBytes > 0 ? i.disk.freeBytes / i.disk.totalBytes : 1;
    if (freeRatio < 0.05 || i.disk.freeBytes < 100_000_000) add('disk', 'warn', 'Disk space is nearly full; uploads and backups may start failing.', `${DOCS}deploy/`);
    else add('disk', 'ok', 'Disk space is healthy.');
  }

  if (i.jobsPaused) {
    const j = i.jobsPaused;
    if (j.corrupt) add('jobs-paused', 'warn', 'The background-jobs pause file cannot be read, so jobs are running. Pause again from Tools if you meant to hold them.', `${DOCS}admin/tools/`);
    else if (j.paused) add('jobs-paused', 'warn', 'Background jobs are paused, so scheduled posts, emails and webhooks wait until you resume them in Tools.', `${DOCS}admin/tools/`);
    else add('jobs-paused', 'ok', 'Background jobs are not paused.');
  }

  return out;
}

export function summarizeSiteHealth(checks: SiteHealthCheck[]): { status: SiteHealthStatus; problems: number } {
  const problems = checks.filter((c) => c.status !== 'ok').length;
  return { status: checks.some((c) => c.status === 'fail') ? 'fail' : problems ? 'warn' : 'ok', problems };
}

