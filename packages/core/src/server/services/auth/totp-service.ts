/**
 * @module services/auth/totp-service.ts
 * @description Two-factor authentication with authenticator apps (TOTP, RFC 6238: HMAC-SHA1,
 * 30-second steps, 6 digits). No dependencies.
 *
 * - Setup stores a pending secret; it only takes effect after the user proves one code.
 * - Each accepted step is recorded, so a code can't be replayed.
 * - Password login with TOTP enabled returns a short-lived login ticket instead of a session.
 * - Secrets are encrypted with `MAYO_SECRET_KEY` (written to `.env` at install), so a copy of the
 *   database alone does not reveal them. Without a key they are stored as they are; older plain rows
 *   are encrypted on their next use.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { userTotp } from '../../db/schema.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { AuthError } from './auth-service.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from '../ai/secret-box.js';
import { getSharedState, SharedStateFullError } from '../shared/shared-state.js';

const PURPOSE = 'totp-secret';
const seal = (secret: string) => (secretKeyConfigured() ? encryptSecret(secret, PURPOSE) : secret);
const open = (stored: string) => (stored.startsWith('v1:') ? decryptSecret(stored, PURPOSE) : stored);

const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) for a given counter. */
export function hotp(key: Buffer, counter: number, digits: number = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(msg).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return code.toString().padStart(digits, '0');
}

export function currentStep(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** Returns the matching step (±1 step clock drift) or null. */
export function matchTotp(secretB32: string, code: string, nowMs: number = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const step = currentStep(nowMs);
  for (const s of [step - 1, step, step + 1]) {
    const expected = Buffer.from(hotp(key, s));
    if (timingSafeEqual(expected, Buffer.from(code))) return s;
  }
  return null;
}

export async function isTotpEnabled(db: MayoDB, userId: string): Promise<boolean> {
  const row = await execGet(db.select({ enabled: userTotp.enabled }).from(userTotp).where(eq(userTotp.userId, userId)));
  return Boolean(row?.enabled);
}

/** Creates (or replaces) a pending secret. Refuses while 2FA is already enabled. */
export async function beginTotpSetup(
  db: MayoDB,
  user: { id: string; username: string },
  issuer: string
): Promise<{ secret: string; otpauthUrl: string }> {
  if (await isTotpEnabled(db, user.id)) {
    throw new AuthError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already on. Turn it off first.', 409);
  }
  const secret = base32Encode(randomBytes(20));
  await execRun(
    db
      .insert(userTotp)
      .values({ userId: user.id, secret: seal(secret), enabled: false, lastUsedStep: 0 })
      .onConflictDoUpdate({ target: userTotp.userId, set: { secret: seal(secret), enabled: false, lastUsedStep: 0 } })
  );
  const label = encodeURIComponent(`${issuer}:${user.username}`);
  const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauthUrl };
}

/**
 * Checks a code for a user and records the step so it can't be used again.
 * `requireEnabled` = false is used while confirming setup.
 */
async function consumeCode(db: MayoDB, userId: string, code: string, requireEnabled: boolean, nowMs: number) {
  return execTransaction(db, async (tx) => {
    const row = await execGet(tx.select().from(userTotp).where(eq(userTotp.userId, userId)));
    if (!row || (requireEnabled && !row.enabled)) return false;
    const secret = open(row.secret);
    const step = matchTotp(secret, code, nowMs);
    if (step === null || step <= row.lastUsedStep) return false;
    await execRun(
      tx.update(userTotp).set({ lastUsedStep: step, enabled: true, ...(row.secret === secret ? { secret: seal(secret) } : {}) }).where(eq(userTotp.userId, userId))
    );
    return true;
  });
}

export async function enableTotp(db: MayoDB, userId: string, code: string, nowMs: number = Date.now()): Promise<void> {
  if (await isTotpEnabled(db, userId)) {
    throw new AuthError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already on.', 409);
  }
  if (!(await consumeCode(db, userId, code, false, nowMs))) {
    throw new AuthError('INVALID_TOTP_CODE', 'That code is not valid. Check the time on your phone and try again.', 400);
  }
}

export async function verifyTotpForLogin(db: MayoDB, userId: string, code: string, nowMs: number = Date.now()): Promise<boolean> {
  return consumeCode(db, userId, code, true, nowMs);
}

export async function disableTotp(db: MayoDB, userId: string): Promise<void> {
  await execRun(db.delete(userTotp).where(eq(userTotp.userId, userId)));
}

// -----------------------------------------------------------------------------
// Login tickets: issued after a correct password when 2FA is on. Shared state, bounded in memory mode.
// -----------------------------------------------------------------------------

const TICKET_TTL_MS = 5 * 60 * 1000;
const MAX_TICKET_ATTEMPTS = 5;

/**
 * Wrong authenticator codes are counted per account across all tickets: a known password must not allow endless
 * guessing of the 6-digit code by asking for new tickets. After this many wrong codes within the window, two-factor
 * sign-in for the account is paused for an hour (the owner can still use the CLI to reset it).
 */
export const MAX_FAILED_CODES = 15;
const FAILED_CODES_WINDOW_MS = 60 * 60_000;
export const TOTP_LOCK_MS = 60 * 60_000;

export async function recordFailedTotpCode(userId: string, nowMs: number = Date.now()): Promise<void> {
  const { count } = await getSharedState().hit('totp-fail', userId, FAILED_CODES_WINDOW_MS, nowMs);
  if (count >= MAX_FAILED_CODES) {
    await getSharedState().put('totp-lock', userId, String(nowMs + TOTP_LOCK_MS), TOTP_LOCK_MS, nowMs);
  }
}

/** True while the account is paused. Looking does not change anything (the value is put back as it was). */
export async function isTotpLocked(userId: string, nowMs: number = Date.now()): Promise<boolean> {
  const until = await getSharedState().take('totp-lock', userId, nowMs);
  if (until === null) return false;
  await getSharedState().put('totp-lock', userId, until, Math.max(1, Number(until) - nowMs), nowMs);
  return true;
}

export async function clearTotpFailures(userId: string): Promise<void> {
  await getSharedState().take('totp-fail', userId);
  await getSharedState().take('totp-lock', userId);
}

interface Ticket {
  userId: string;
  expiresAt: number;
  attempts: number;
}

export function totpLockedError(): AuthError {
  return new AuthError('MFA_LOCKED', 'Too many wrong codes for this account. Two-factor sign-in is paused for an hour.', 429);
}

export async function issueLoginTicket(userId: string, nowMs: number = Date.now()): Promise<string> {
  const ticket = randomBytes(32).toString('base64url');
  const value: Ticket = { userId, expiresAt: nowMs + TICKET_TTL_MS, attempts: 0 };
  try {
    await getSharedState().put('mfa-ticket', ticket, JSON.stringify(value), TICKET_TTL_MS, nowMs);
  } catch (err) {
    if (err instanceof SharedStateFullError) {
      throw new AuthError('TOO_MANY_PENDING_LOGINS', 'Too many pending sign-ins. Try again shortly.', 429);
    }
    throw err;
  }
  return ticket;
}

/**
 * Validates the code for a ticket. Consumes the ticket on success or after too many attempts.
 * `onWrongCode` is called after each wrong code with the account id and the attempt number on this ticket.
 */
export async function redeemLoginTicket(
  db: MayoDB,
  ticket: string,
  code: string,
  nowMs: number = Date.now(),
  onWrongCode?: (userId: string, attempt: number) => void
): Promise<string> {
  // Taken atomically so two servers can't both redeem it; put back below after a wrong code.
  const raw = await getSharedState().take('mfa-ticket', ticket, nowMs);
  if (raw === null) {
    throw new AuthError('MFA_TICKET_INVALID', 'Your sign-in expired. Enter your password again.', 401);
  }
  const entry = JSON.parse(raw) as Ticket;
  if (await isTotpLocked(entry.userId, nowMs)) throw totpLockedError();
  entry.attempts += 1;
  if (await verifyTotpForLogin(db, entry.userId, code, nowMs)) {
    await clearTotpFailures(entry.userId);
    return entry.userId;
  }
  await recordFailedTotpCode(entry.userId, nowMs);
  onWrongCode?.(entry.userId, entry.attempts);
  if (entry.attempts >= MAX_TICKET_ATTEMPTS) {
    throw new AuthError('MFA_TICKET_INVALID', 'Too many wrong codes. Enter your password again.', 401);
  }
  await getSharedState().put('mfa-ticket', ticket, JSON.stringify(entry), entry.expiresAt - nowMs, nowMs);
  throw new AuthError('INVALID_TOTP_CODE', 'That code is not valid.', 401);
}
