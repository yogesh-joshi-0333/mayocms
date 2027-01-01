/**
 * @module services/system/diagnostics.ts
 * @description Security checks for `mayo doctor` and a support bundle for `mayo diagnostics` (SEC-SCAN/IR).
 * The bundle lists setting NAMES, never values, and every line is scrubbed for secret-looking text before it is returned.
 */
import { existsSync, statSync } from 'node:fs';
import { cpus, freemem, release, totalmem } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { findScanner, requireAvScanner } from '../media/av-scan.js';

type Env = Record<string, string | undefined>;
export interface SecurityCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|DATABASE_URL|DSN|AUTH|OTP|PIN|SEED/i;

/** Provider key shapes that can hide inside a longer string under an innocent name (task 161/164). */
const PROVIDER_KEY =
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}|shpat_[A-Fa-f0-9]{24,}|dop_v1_[A-Fa-f0-9]{32,}|pypi-[A-Za-z0-9_-]{24,})\b/g;

/** Replaces provider key shapes in a string, wherever they hide. */
export function scrubProviderKeys(value: string): string {
  return value.replace(PROVIDER_KEY, '[redacted]');
}

/** Checks that need no database: key strength, file permissions, production mode. */
export function getSecurityChecks(baseDir: string, env: Env = process.env, platform: string = process.platform): SecurityCheck[] {
  const out: SecurityCheck[] = [];
  const add = (name: string, status: SecurityCheck['status'], detail: string) => out.push({ name, status, detail });
  const key = env.MAYO_SECRET_KEY ?? '';
  if (!key) add('secret key', env.NODE_ENV === 'production' ? 'warn' : 'ok', 'MAYO_SECRET_KEY is not set; stored AI and licence keys cannot be sealed.');
  else if (key.length < 32) add('secret key', 'fail', 'MAYO_SECRET_KEY is shorter than 32 characters.');
  else add('secret key', 'ok', 'MAYO_SECRET_KEY is set and long enough');
  const previous = (env.MAYO_SECRET_KEY_PREVIOUS ?? '').trim();
  if (previous && previous.length < 32) add('previous secret key', 'warn', 'MAYO_SECRET_KEY_PREVIOUS is shorter than 32 characters, so it is ignored and secrets sealed with it cannot be opened.');
  else if (previous && previous === key.trim()) add('previous secret key', 'warn', 'MAYO_SECRET_KEY_PREVIOUS is the same as MAYO_SECRET_KEY, so the key has not been rotated. Set a new MAYO_SECRET_KEY and keep the old one as MAYO_SECRET_KEY_PREVIOUS.');
  else if (previous) add('previous secret key', 'ok', 'MAYO_SECRET_KEY_PREVIOUS is set for key rotation');
  if (platform !== 'win32') {
    for (const file of ['.env', join('data', 'mayo.db')]) {
      const path = join(baseDir, file);
      if (!existsSync(path)) continue;
      const mode = statSync(path).mode & 0o777;
      const label = file.split(/[\\/]/).join('/');
      // Writable by everyone is worse than readable: anyone on the server
      // could swap the secret key or the database itself.
      if (mode & 0o002) add(`permissions ${label}`, 'fail', `${label} is writable by every user on this server (mode ${mode.toString(8)}). Run chmod 600 ${label}.`);
      else add(`permissions ${label}`, mode & 0o004 ? 'warn' : 'ok', mode & 0o004 ? `${label} is readable by every user on this server (mode ${mode.toString(8)}). Run chmod 600 ${label}.` : 'not world-readable');
    }
    // Folders: data writable by everyone lets anyone swap the database
    // file; backups readable by everyone expose account data. A plain
    // 755 data folder is the normal install and does not warn.
    for (const [folder, bad, why] of [
      ['data', 0o002, 'writable by every user on this server, so anyone can swap the database file'],
      [join('data', 'backups'), 0o005, 'readable by every user on this server, and backups hold account data'],
    ] as const) {
      const path = join(baseDir, folder);
      if (!existsSync(path)) continue;
      const mode = statSync(path).mode & 0o777;
      const label = folder.split('\\').join('/');
      add(`permissions ${label}`, mode & bad ? 'warn' : 'ok', mode & bad ? `${label} is ${why} (mode ${mode.toString(8)}). Run chmod 700 ${label}.` : 'not open to everyone');
    }
  }
  const trustProxy = (env.TRUST_PROXY ?? '').trim().toLowerCase();
  if (trustProxy) {
    add('trusted proxies', trustProxy === 'true' ? 'warn' : 'ok',
      trustProxy === 'true'
        ? 'TRUST_PROXY=true trusts every proxy, so visitors can fake their address and dodge rate limits. Set the number of proxies, or their IP addresses.'
        : 'TRUST_PROXY names the proxies in front of Mayo.');
  }
  const siteUrl = (env.SITE_URL ?? '').trim();
  if (siteUrl) {
    const plainHttp = /^http:\/\//i.test(siteUrl) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(siteUrl);
    add('site address', plainHttp && env.NODE_ENV === 'production' ? 'warn' : 'ok',
      plainHttp && env.NODE_ENV === 'production'
        ? 'SITE_URL starts with http:// on a live site, so sign-ins and passkeys are not protected in transit. Use https://.'
        : 'SITE_URL is set.');
  }
  add('production mode', env.NODE_ENV === 'production' ? 'ok' : 'warn', env.NODE_ENV === 'production' ? 'NODE_ENV=production' : 'NODE_ENV is not production');
  if (env.MAYO_SETUP_TOKEN && existsSync(join(baseDir, 'data', 'installed.lock'))) {
    add('setup code', 'warn', 'MAYO_SETUP_TOKEN is still set after installing. Setup is locked, but the code should be removed from the host settings.');
  }
  if (platform !== 'win32') {
    for (const dir of ['data', 'uploads']) {
      const path = join(baseDir, dir);
      if (!existsSync(path)) continue;
      const mode = statSync(path).mode & 0o777;
      if (mode & 0o002) add(`permissions ${dir}/`, 'fail', `${dir}/ can be written by every user on this server (mode ${mode.toString(8)}). Run chmod 750 ${dir}.`);
    }
  }
  const slow = (env.DATABASE_LOG_SLOW_MS ?? '').trim();
  if (!slow) add('slow query log', 'ok', 'DATABASE_LOG_SLOW_MS is not set in the environment (off, or set under Settings → Database)');
  else if (!/^\d+$/.test(slow) || Number(slow) > 3_600_000) add('slow query log', 'warn', 'DATABASE_LOG_SLOW_MS must be a whole number from 0 to 3600000; Mayo will not start with this value.');
  else if (Number(slow) > 0 && Number(slow) < 50) add('slow query log', 'warn', `DATABASE_LOG_SLOW_MS=${slow} logs nearly every query and fills the log; 200 is a useful start.`);
  else add('slow query log', 'ok', Number(slow) === 0 ? 'slow query log is off' : `queries slower than ${slow} ms are logged (shape only, no values)`);
  const pluginLimit = (env.MAYO_MAX_ACTIVE_PLUGINS ?? '').trim();
  if (!pluginLimit) add('plugin limit', 'ok', 'MAYO_MAX_ACTIVE_PLUGINS is not set in the environment (default 20, or set under Settings → Plugins)');
  else if (!/^\d+$/.test(pluginLimit) || Number(pluginLimit) < 1 || Number(pluginLimit) > 1000) add('plugin limit', 'warn', 'MAYO_MAX_ACTIVE_PLUGINS must be a whole number from 1 to 1000; Mayo will not start with this value.');
  else if (Number(pluginLimit) > 100) add('plugin limit', 'warn', `MAYO_MAX_ACTIVE_PLUGINS=${pluginLimit} lets that many plugin processes run at once; check the host has the memory.`);
  else add('plugin limit', 'ok', `at most ${pluginLimit} plugins run at once`);
  // Upload switches. The scanner program and the PDF allowance stay in the environment:
  // naming a program to run, or letting active PDF content in, is a host decision, not an admin one.
  const forcedScanner = env.AV_SCANNER_PATH?.trim();
  const scanner = findScanner(env);
  if (forcedScanner && !scanner) {
    add('antivirus scanner', 'warn', `AV_SCANNER_PATH is set but ${isAbsolute(forcedScanner) ? 'that file cannot be run' : 'it is not an absolute path'}, so no scan runs${requireAvScanner(env) ? ' and uploads are refused' : ''}. Fix the path or remove it.`);
  } else if (requireAvScanner(env) && !scanner) {
    add('antivirus scanner', 'warn', 'MEDIA_REQUIRE_AV is on but no clamscan/clamdscan was found, so uploads are refused. Install a scanner or turn the requirement off (Settings → Upload limits).');
  } else {
    add('antivirus scanner', 'ok', scanner ? 'a scanner is available for uploads' : 'no scanner on this server; uploads are not scanned (not required)');
  }
  const onlyOne = (name: string, label: string, onDetail: string, offDetail: string) => {
    const value = (env[name] ?? '').trim();
    if (value === '1') add(label, 'warn', onDetail);
    else if (value && value !== '0') add(label, 'warn', `${name} is set to a value Mayo ignores (only 1 turns it on), so it is off. Set it to 1 or remove it.`);
    else add(label, 'ok', offDetail);
  };
  onlyOne('MAYO_ALLOW_PDF_ACTIONS', 'pdf active content', 'MAYO_ALLOW_PDF_ACTIONS=1: PDFs with JavaScript, launch actions or embedded files are accepted. Remove it unless a trusted source needs them.', 'PDFs with active content are refused');
  onlyOne('MAYO_AI_ALLOW_PRIVATE_URLS', 'ai private addresses', 'MAYO_AI_ALLOW_PRIVATE_URLS=1: the AI assistant may call a provider on a private network (a local model). Keep it only for that.', 'the AI assistant only calls public https addresses');
  const fileEdit = (env.MAYO_DISABLE_FILE_EDIT ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(fileEdit)) add('theme file editor', 'ok', 'turned off with MAYO_DISABLE_FILE_EDIT');
  else if (fileEdit && !['0', 'false', 'no', 'off'].includes(fileEdit)) add('theme file editor', 'warn', 'MAYO_DISABLE_FILE_EDIT is set to a value Mayo ignores (1, true or yes turns the editor off), so Super Admins can still edit theme files.');
  else add('theme file editor', 'ok', 'on for Super Admins only; set MAYO_DISABLE_FILE_EDIT=1 to turn it off');
  // Environment-only switches whose wrong value Mayo silently ignores: the endpoint stays off, added
  // themes and plugins are not kept, or the setup wizard hides a database. Name the exact value that
  // works; never print a secret, and never print a value the owner may have mistyped a secret into.
  const endpoint = (name: string, key: string, what: string) => {
    const value = env[key] ?? '';
    if (!value) add(name, 'ok', `${what} is off (${key} is not set)`);
    else if (value.length < 16) add(name, 'warn', `${key} is set but shorter than 16 characters, so ${what} stays off. Use a longer secret.`);
    else add(name, 'ok', `${what} is on and needs its Bearer secret`);
  };
  endpoint('metrics endpoint', 'METRICS_TOKEN', 'the /metrics endpoint');
  endpoint('scheduled-jobs endpoint', 'CRON_SECRET', 'the scheduled-jobs web address');

  const store = (env.MAYO_PACKAGES_STORE ?? '').trim();
  if (!store) add('added packages store', 'ok', 'themes and plugins added in the admin are kept on disk');
  else if (store === 'db') add('added packages store', 'ok', 'MAYO_PACKAGES_STORE=db: added themes and plugins are kept in the database');
  else add('added packages store', 'warn', 'MAYO_PACKAGES_STORE is set to a value Mayo ignores: only MAYO_PACKAGES_STORE=db keeps added themes and plugins in the database, so on a host that keeps no files they would be lost on the next deploy');

  const onlyOneKey = (name: string, key: string, on: string, off: string) => {
    const value = (env[key] ?? '').trim();
    if (!value || value === '0') add(name, 'ok', off);
    else if (value === '1') add(name, 'ok', on);
    else add(name, 'warn', `${key} is set to a value Mayo ignores: only ${key}=1 turns this on`);
  };
  onlyOneKey('added packages read-only', 'MAYO_PACKAGES_READONLY', 'MAYO_PACKAGES_READONLY=1: adding themes and plugins in the admin is refused', 'themes and plugins can be added in the admin');
  onlyOneKey('experimental PostgreSQL', 'MAYO_EXPERIMENTAL_POSTGRES', 'MAYO_EXPERIMENTAL_POSTGRES=1: PostgreSQL is offered in the setup wizard', 'PostgreSQL is not offered in the setup wizard');
  onlyOneKey('experimental MySQL', 'MAYO_EXPERIMENTAL_MYSQL', 'MAYO_EXPERIMENTAL_MYSQL=1: MySQL is offered in the setup wizard', 'MySQL is not offered in the setup wizard');

  const supervisor = (env.MAYO_SUPERVISOR ?? '').trim();
  if (!supervisor) add('update supervisor', 'ok', 'an npm install runs under the update supervisor');
  else if (supervisor === 'off') add('update supervisor', 'ok', 'MAYO_SUPERVISOR=off: the server runs directly, without update rollback');
  else add('update supervisor', 'warn', 'MAYO_SUPERVISOR is set to a value Mayo ignores: only MAYO_SUPERVISOR=off runs the server directly');

  const updateUrl = (env.MAYO_UPDATE_URL ?? '').trim();
  if (!updateUrl) {
    add('update address', 'ok', 'updates are looked up at the official release address');
  } else {
    let parsed: URL | null = null;
    try { parsed = new URL(updateUrl); } catch { parsed = null; }
    const local = parsed !== null && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.toLowerCase());
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      add('update address', 'warn', 'MAYO_UPDATE_URL is not a full web address, so update checks will fail');
    } else if (parsed.protocol === 'http:' && !(local && env.NODE_ENV !== 'production')) {
      add('update address', 'warn', 'MAYO_UPDATE_URL uses plain http: use an https address for the update mirror');
    } else if (!(env.MAYO_MARKETPLACE_KEYS ?? '').trim()) {
      add('update address', 'warn', 'MAYO_UPDATE_URL points at a mirror, but MAYO_MARKETPLACE_KEYS is not set, so no release signature is trusted and update checks will fail');
    } else {
      add('update address', 'ok', 'updates are looked up at the MAYO_UPDATE_URL mirror, signed by MAYO_MARKETPLACE_KEYS');
    }
  }
  return out;
}

/** Removes secret-looking text from a line: key=value pairs with a secret name, bearer tokens, URL passwords, long hex/base64 runs. */
export function scrubLine(line: string): string {
  return scrubProviderKeys(line)
    .replace(/\b(Cookie|Set-Cookie):[^\n]*/gi, '$1: [redacted]')
    // Any Authorization scheme (Bearer, Basic, Token, a bare value): the whole header value goes.
    .replace(/\b(Authorization:\s*)[^\n,;]+/gi, '$1[redacted]')
    .replace(
      /(\b[\w.-]*(?:key|secret|token|password|passwd|credential|signature|session|cookie|otp|authorization|auth(?![a-z])|dsn(?![a-z]))[\w.-]*\b["']?\s*(?:[:=]|\bis\b)\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1[redacted]'
    )
    // One-time-code names as a whole segment (pin_code, my-pin), never inside a word like "shipping".
    .replace(
      /(\b(?:[A-Za-z][\w.-]*[_-])?(?:pin|mfa|totp)(?:[_-][\w.-]*)?["']?\s*(?:[:=]|\bis\b)\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1[redacted]'
    )
    // The same codes written as a phrase: "pin is 1234", "verification code 998877".
    .replace(
      /\b((?:pin|otp|mfa|totp)(?: code)?|verification code|recovery code|security code|access code|auth code|one[- ]time code)(\s*(?:is|:|=)\s*|\s+)("[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1 [redacted]'
    )
    .replace(/([?&][\w.-]*(?:token|secret|password|passwd|auth|sig|signature|key|code|otp|pin|session|credential)[\w.-]*=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*):[^\s/@]+@/gi, '$1:[redacted]@')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[redacted]');
}

/** scrubLine for a whole text, plus private-key blocks (their short middle lines scrub clean on their own). */
export function scrubText(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted]')
    // A cut-off block (no END line) is still a private key: drop it to the end of the text.
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/g, '[redacted]')
    .split('\n')
    .map(scrubLine)
    .join('\n');
}

/** The support bundle: versions, host, setting names, doctor results. No values, no content. */
export function buildDiagnosticsBundle(input: { version: string; checks: Array<{ name: string; status: string; detail: string }>; env?: Env; extraLines?: string[] }): string {
  const env = input.env ?? process.env;
  const names = Object.keys(env).filter((n) => (env[n] ?? '').trim() !== '' && /^(MAYO_|SITE_|DATABASE_|NODE_ENV|PORT|HOST|SMTP_|S3_|BLOB_|BACKUP_|STORAGE_|UPLOADS_|MAX_|THEME_|SESSION_|PASSKEY_|LOGIN_|PUBLIC_|SEARCH_|AI_|TRUST_|CORS_|HSTS_|LOG_|NEW_DEVICE|MARKETPLACE_|PAYMENTS_|STRIPE_|RAZORPAY_|CRON_|METRICS_)/.test(n)).sort();
  const lines = [
    `mayo ${input.version}`,
    `node ${process.versions.node} ${process.platform} ${process.arch}`,
    // Host size for support (small-host memory trouble is common); no hostname.
    `host: ${cpus().length} cpu(s), ${Math.round(totalmem() / 1048576)} MB memory (${Math.round(freemem() / 1048576)} MB free), os ${release()}`,
    `settings present (names only): ${names.map((n) => (SECRET_NAME.test(n) ? `${n} (secret)` : n)).join(', ') || 'none'}`,
    ...(input.extraLines?.length ? ['', ...input.extraLines.slice(0, 50)] : []),
    '',
    ...input.checks.map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`),
  ];
  return scrubText(lines.join('\n'));
}

export interface OpsCheckInput {
  /** Job counts by status, or null when the queue could not be read. */
  jobs: { pending: number; failed: number; dead: number } | null;
  /** Age of the oldest pending job in seconds, when known. */
  oldestPendingAgeSeconds?: number | null;
  /** ISO time of the newest database backup, or null when there is none. */
  lastBackupAt: string | null;
  /** False when backups are the host/database provider's job (no local backup folder in use). */
  backupsAvailable: boolean;
  nowMs?: number;
}

/** A pending job older than this usually means no worker/cron is running. */
export const OLDEST_PENDING_WARN_SECONDS = 60 * 60;
/** Same limit Site Health uses for the last backup. */
export const BACKUP_MAX_AGE_DAYS = 7;
/** A backup stamped further than this ahead of now means a moved clock, not a fresh backup. */
export const BACKUP_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/**
 * Operation checks for `mayo doctor` / `mayo diagnostics` (tasks 163/164):
 * dead/failed jobs, a stuck pending queue and backup age. Warnings, never
 * failures: a site with a dead job still serves pages, and doctor's exit 3
 * is for "this install is broken", not "an admin should look at Tools".
 * Pure: the caller reads the database and the backup folder.
 */
export function getOpsChecks(input: OpsCheckInput): SecurityCheck[] {
  const out: SecurityCheck[] = [];
  const add = (name: string, status: SecurityCheck['status'], detail: string) => out.push({ name, status, detail });
  if (!input.jobs) {
    add('jobs', 'warn', 'The job queue could not be read.');
  } else {
    // Name every problem in the one jobs line: dead jobs must not hide a
    // stuck queue (no worker running) behind them.
    const problems: string[] = [];
    if (input.jobs.dead > 0) {
      problems.push(`${input.jobs.dead} background job(s) failed permanently (dead). Review them under Admin -> Tools -> Jobs; retry or delete them there.`);
    }
    if (input.jobs.failed > 0) {
      problems.push(`${input.jobs.failed} background job(s) failed and are waiting to retry.`);
    }
    if (
      input.oldestPendingAgeSeconds !== null &&
      input.oldestPendingAgeSeconds !== undefined &&
      input.oldestPendingAgeSeconds > OLDEST_PENDING_WARN_SECONDS
    ) {
      problems.push(`The oldest pending job is ${Math.floor(input.oldestPendingAgeSeconds / 60)} minutes old. Is a worker or the cron address running?`);
    }
    if (problems.length) add('jobs', 'warn', problems.join(' '));
    else add('jobs', 'ok', input.jobs.pending > 0 ? `${input.jobs.pending} job(s) pending, none failed.` : 'No failed or stuck jobs.');
  }
  if (!input.backupsAvailable) {
    add('backup', 'ok', 'Backups are handled by your host or database provider.');
  } else if (!input.lastBackupAt) {
    add('backup', 'warn', 'No database backup has been made yet. Run mayo backup:create.');
  } else {
    const nowMs = input.nowMs ?? Date.now();
    const backupMs = Date.parse(input.lastBackupAt);
    const ageMs = nowMs - backupMs;
    const ageDays = Math.max(0, ageMs / 86_400_000);
    if (!Number.isFinite(backupMs)) {
      add('backup', 'warn', 'The date of the last database backup cannot be read, so its age is unknown. Run mayo backup:create.');
    } else if (ageMs < -BACKUP_FUTURE_TOLERANCE_MS) {
      add('backup', 'warn', `The last database backup is dated in the future (${input.lastBackupAt}), so its age cannot be trusted. Check the server clock, then run mayo backup:create.`);
    } else if (ageDays > BACKUP_MAX_AGE_DAYS) {
      add('backup', 'warn', `The last database backup is ${Math.floor(ageDays)} days old (limit ${BACKUP_MAX_AGE_DAYS}). Run mayo backup:create and check the daily backup.`);
    } else {
      add('backup', 'ok', `Last database backup ${input.lastBackupAt}.`);
    }
  }
  return out;
}
