// First start of the ready-made Docker image (HO10): make the encryption key once and keep it in the
// site volume (/data/.env, readable by the container user only), then run Mayo. A key given in the
// environment or already in .env is never replaced. The setup code is made by Mayo itself and printed.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** True when a new key was written. Never prints the key. */
export function ensureDockerSecretKey(siteDir, env = process.env) {
  if ((env.MAYO_SECRET_KEY ?? '').trim().length >= 32) return false;
  mkdirSync(siteDir, { recursive: true });
  const envFile = join(siteDir, '.env');
  const existing = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  if (/^MAYO_SECRET_KEY=\S+/m.test(existing)) return false; // a key is there: keep it, even a short one
  const line = `MAYO_SECRET_KEY=${randomBytes(32).toString('base64url')}\n`;
  appendFileSync(envFile, `${existing && !existing.endsWith('\n') ? '\n' : ''}${line}`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(envFile, 0o600); // `mode` above only applies to a new file
  } catch {
    // a file system without permissions
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  ensureDockerSecretKey(process.env.MAYO_SITE_DIR ?? '/data');
  const child = spawn('npm', ['start'], { stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => process.exit(signal ? 1 : (code ?? 1)));
}
