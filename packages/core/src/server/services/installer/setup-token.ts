/**
 * @module services/installer/setup-token.ts
 * @description The one-time setup code. Until Mayo is installed, whoever reaches the server could run /setup and
 * become super-admin, and Mayo listens on all addresses by default. So the first start writes a random code to
 * data/setup-token (and prints it); the setup wizard asks for it. MAYO_SETUP_TOKEN sets it for scripted installs.
 */

import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: people copy it from a terminal
const tokenFile = (baseDir: string) => join(baseDir, 'data', 'setup-token');

function newToken(): string {
  const chars = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');
  return chars.match(/.{4}/g)!.join('-'); // 80 bits
}

const normalise = (token: string) => token.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The setup code, created on first use. */
export function ensureSetupToken(baseDir: string): string {
  const fromEnv = process.env.MAYO_SETUP_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const file = tokenFile(baseDir);
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(join(baseDir, 'data'), { recursive: true });
  const token = newToken();
  try {
    const fd = openSync(file, 'wx', 0o600);
    writeSync(fd, `${token}\n`);
    closeSync(fd);
    return token;
  } catch {
    return readFileSync(file, 'utf8').trim(); // created by a concurrent first request
  }
}

/** Constant-time check of a code typed by the person installing. */
export function isValidSetupToken(baseDir: string, given: unknown): boolean {
  if (typeof given !== 'string' || !normalise(given)) return false;
  const digest = (v: string) => createHash('sha256').update(normalise(v)).digest();
  return timingSafeEqual(digest(given), digest(ensureSetupToken(baseDir)));
}

export function removeSetupToken(baseDir: string): void {
  rmSync(tokenFile(baseDir), { force: true });
}

/**
 * Only one install may run at a time: two at once each migrated and seeded (two super-admins), and the loser's
 * clean-up deleted the winner's database. Returns a release function, or null while another install runs.
 * A lock older than 10 minutes is from a crashed install and is taken over.
 */
export function acquireInstallLock(baseDir: string): (() => void) | null {
  const file = join(baseDir, 'data', 'install.lock.tmp');
  mkdirSync(join(baseDir, 'data'), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      closeSync(openSync(file, 'wx'));
      return () => rmSync(file, { force: true });
    } catch {
      try {
        if (Date.now() - statSync(file).mtimeMs < 10 * 60_000) return null;
        rmSync(file, { force: true });
      } catch {
        // removed in between: try again
      }
    }
  }
  return null;
}

/** True while acquireInstallLock() is held on this disk. */
export function isInstallRunning(baseDir: string): boolean {
  return existsSync(join(baseDir, 'data', 'install.lock.tmp'));
}
