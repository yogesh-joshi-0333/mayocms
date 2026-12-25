/**
 * @module services/system/diagnostics.ts
 * @description Security checks for `mayo doctor` and a support bundle for `mayo diagnostics` (SEC-SCAN/IR).
 * The bundle lists setting NAMES, never values, and every line is scrubbed for secret-looking text before it is returned.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;
export interface SecurityCheck {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|PASS|CREDENTIAL|DATABASE_URL|DSN/i;

/** Checks that need no database: key strength, file permissions, production mode. */
export function getSecurityChecks(baseDir: string, env: Env = process.env, platform: string = process.platform): SecurityCheck[] {
  const out: SecurityCheck[] = [];
  const add = (name: string, status: SecurityCheck['status'], detail: string) => out.push({ name, status, detail });
  const key = env.MAYO_SECRET_KEY ?? '';
  if (!key) add('secret key', env.NODE_ENV === 'production' ? 'warn' : 'ok', 'MAYO_SECRET_KEY is not set; stored AI and licence keys cannot be sealed.');
  else if (key.length < 32) add('secret key', 'fail', 'MAYO_SECRET_KEY is shorter than 32 characters.');
  else add('secret key', 'ok', 'MAYO_SECRET_KEY is set and long enough');
  if (platform !== 'win32') {
    for (const file of ['.env', join('data', 'mayo.db')]) {
      const path = join(baseDir, file);
      if (!existsSync(path)) continue;
      const mode = statSync(path).mode & 0o777;
      add(`permissions ${file}`, mode & 0o004 ? 'warn' : 'ok', mode & 0o004 ? `${file} is readable by every user on this server (mode ${mode.toString(8)}). Run chmod 600 ${file}.` : 'not world-readable');
    }
  }
  add('production mode', env.NODE_ENV === 'production' ? 'ok' : 'warn', env.NODE_ENV === 'production' ? 'NODE_ENV=production' : 'NODE_ENV is not production');
  return out;
}

/** Removes secret-looking text from a line: key=value pairs with a secret name, bearer tokens, URL passwords, long hex/base64 runs. */
export function scrubLine(line: string): string {
  return line
    .replace(/(\b[\w.-]*(?:key|secret|token|password|passwd|credential)[\w.-]*\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*):[^\s/@]+@/gi, '$1:[redacted]@')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[redacted]');
}

/** The support bundle: versions, host, setting names, doctor results. No values, no content. */
export function buildDiagnosticsBundle(input: { version: string; checks: Array<{ name: string; status: string; detail: string }>; env?: Env }): string {
  const env = input.env ?? process.env;
  const names = Object.keys(env).filter((n) => /^(MAYO_|SITE_|DATABASE_|NODE_ENV|PORT)/.test(n)).sort();
  const lines = [
    `mayo ${input.version}`,
    `node ${process.versions.node} ${process.platform} ${process.arch}`,
    `settings present (names only): ${names.map((n) => (SECRET_NAME.test(n) ? `${n} (secret)` : n)).join(', ') || 'none'}`,
    '',
    ...input.checks.map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`),
  ];
  return lines.map(scrubLine).join('\n');
}
