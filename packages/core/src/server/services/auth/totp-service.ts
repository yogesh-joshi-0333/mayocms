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

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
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
  // Authenticator apps show "123 456"; people copy it with the space.
  code = code.replace(/[\s-]/g, '');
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

/**
 * An unfinished setup is only good for this long: a pending secret shown on
 * screen (or left in an abandoned tab) must not stay usable for ever. The
 * row's createdAt stamps when the current setup began, so no extra column.
 */
export const TOTP_SETUP_TTL_MS = 30 * 60_000;

/** Stored times are ISO, or the database default `YYYY-MM-DD HH:MM:SS` (UTC). */
function parseStoredTime(value: string): number {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}Z`
    : value;
  return Date.parse(normalized);
}

function pendingSetupExpiresAt(row: { enabled: boolean; createdAt: string }): number | null {
  if (row.enabled) return null;
  const started = parseStoredTime(row.createdAt);
  return Number.isFinite(started) ? started + TOTP_SETUP_TTL_MS : null;
}

export async function getTotpStatus(
  db: MayoDB,
  userId: string,
  nowMs: number = Date.now()
): Promise<{ enabled: boolean; setupPending: boolean; setupExpiresAt: string | null }> {
  const row = await execGet(
    db.select({ enabled: userTotp.enabled, createdAt: userTotp.createdAt }).from(userTotp).where(eq(userTotp.userId, userId))
  );
  const expiresAt = row ? pendingSetupExpiresAt(row) : null;
  const setupPending = expiresAt !== null && expiresAt > nowMs;
  return {
    enabled: Boolean(row?.enabled),
    setupPending,
    setupExpiresAt: setupPending ? new Date(expiresAt).toISOString() : null,
  };
}

/** True while a setup secret exists but two-factor is not on yet (started, never finished). */
export async function hasPendingTotpSetup(db: MayoDB, userId: string): Promise<boolean> {
  const row = await execGet(db.select({ enabled: userTotp.enabled }).from(userTotp).where(eq(userTotp.userId, userId)));
  return Boolean(row) && !row?.enabled;
}

/**
 * Wrong codes against a pending setup are counted per account, not per
 * address: a stolen session guessing from many addresses must not get a
 * fresh budget each time. At this many, the pending secret is dropped and
 * setup starts again (which needs the current password).
 */
export const MAX_TOTP_SETUP_FAILURES = 5;
const TOTP_SETUP_FAILURE_SPACE = 'totp-setup-fail';

/** Creates (or replaces) a pending secret. Refuses while 2FA is already enabled. */
export async function beginTotpSetup(
  db: MayoDB,
  user: { id: string; username: string },
  issuer: string,
  nowMs: number = Date.now()
): Promise<{ secret: string; otpauthUrl: string; expiresAt: string }> {
  if (await isTotpEnabled(db, user.id)) {
    throw new AuthError('TOTP_ALREADY_ENABLED', 'Two-factor authentication is already on. Turn it off first.', 409);
  }
  const secret = base32Encode(randomBytes(20));
  const startedAt = new Date(nowMs).toISOString();
  await execRun(
    db
      .insert(userTotp)
      .values({ userId: user.id, secret: seal(secret), enabled: false, lastUsedStep: 0, recoveryCodes: null, createdAt: startedAt })
      .onConflictDoUpdate({
        target: userTotp.userId,
        set: { secret: seal(secret), enabled: false, lastUsedStep: 0, recoveryCodes: null, createdAt: startedAt },
      })
  );
  // A fresh secret (setup needed the current password) starts with a fresh budget.
  await getSharedState().take(TOTP_SETUP_FAILURE_SPACE, user.id);
  const label = encodeURIComponent(`${issuer}:${user.username}`);
  const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauthUrl, expiresAt: new Date(nowMs + TOTP_SETUP_TTL_MS).toISOString() };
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
  const pending = await execGet(
    db.select({ enabled: userTotp.enabled, createdAt: userTotp.createdAt }).from(userTotp).where(eq(userTotp.userId, userId))
  );
  if (pending) {
    const expiresAt = pendingSetupExpiresAt(pending);
    if (expiresAt === null || expiresAt <= nowMs) {
      // Fail closed and drop the stale secret: setup must be started again.
      await execRun(db.delete(userTotp).where(eq(userTotp.userId, userId)));
      throw new AuthError(
        'TOTP_SETUP_EXPIRED',
        'This two-factor setup has expired. Start setup again to get a fresh code.',
        400
      );
    }
  }
  if (!(await consumeCode(db, userId, code, false, nowMs))) {
    const { count } = await getSharedState().hit(TOTP_SETUP_FAILURE_SPACE, userId, TOTP_SETUP_TTL_MS, nowMs);
    if (count >= MAX_TOTP_SETUP_FAILURES) {
      // Only the pending row: a parallel successful enable must not be undone.
      await execRun(db.delete(userTotp).where(and(eq(userTotp.userId, userId), eq(userTotp.enabled, false))));
      await getSharedState().take(TOTP_SETUP_FAILURE_SPACE, userId);
      throw new AuthError('INVALID_TOTP_CODE', 'That code is not valid, and this setup has been cancelled after too many wrong codes. Start setup again.', 400);
    }
    throw new AuthError('INVALID_TOTP_CODE', 'That code is not valid. Check the time on your phone and try again.', 400);
  }
  await getSharedState().take(TOTP_SETUP_FAILURE_SPACE, userId);
}

// -----------------------------------------------------------------------------
// Recovery codes: 10 single-use codes, stored only as SHA-256 hashes (they are high-entropy, so no slow hash needed).
// -----------------------------------------------------------------------------

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (i l o 0 1)
const hashRecovery = (code: string) => createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');

/** Lower-cases and strips spaces/dashes so "ABCD-EFGH-JKMN" and "abcdefghjkmn" are the same code. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, '');
}

/** True when the input looks like a recovery code rather than a 6-digit authenticator code. */
export function looksLikeRecoveryCode(code: string): boolean {
  return /^[a-z2-9]{12}$/.test(normalizeRecoveryCode(code));
}

function generateRecoveryCode(): string {
  const bytes = randomBytes(12);
  let raw = '';
  for (const b of bytes) raw += RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** Replaces all recovery codes with a fresh set; returns the plain codes once. Only while 2FA is enabled. */
export async function regenerateRecoveryCodes(db: MayoDB, userId: string): Promise<string[]> {
  if (!(await isTotpEnabled(db, userId))) {
    throw new AuthError('TOTP_NOT_ENABLED', 'Turn on two-factor authentication first.', 409);
  }
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
  await execRun(db.update(userTotp).set({ recoveryCodes: JSON.stringify(codes.map(hashRecovery)) }).where(eq(userTotp.userId, userId)));
  return codes;
}

function parseRecoveryHashes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    return [];
  }
}

export async function countRecoveryCodes(db: MayoDB, userId: string): Promise<number> {
  const row = await execGet(db.select({ r: userTotp.recoveryCodes }).from(userTotp).where(eq(userTotp.userId, userId)));
  return parseRecoveryHashes(row?.r).length;
}

/** Burns a matching unused recovery code. Returns false when none matches. */
async function consumeRecoveryCode(db: MayoDB, userId: string, code: string): Promise<boolean> {
  return execTransaction(db, async (tx) => {
    const row = await execGet(tx.select().from(userTotp).where(eq(userTotp.userId, userId)));
    if (!row || !row.enabled || !row.recoveryCodes) return false;
    const hashes = parseRecoveryHashes(row.recoveryCodes);
    const want = Buffer.from(hashRecovery(code));
    const idx = hashes.findIndex((h) => h.length === want.length && timingSafeEqual(Buffer.from(h), want));
    if (idx < 0) return false;
    hashes.splice(idx, 1);
    // Compare-and-set on the old value so two parallel logins can't both burn the same code.
    await execRun(
      tx.update(userTotp).set({ recoveryCodes: JSON.stringify(hashes) }).where(and(eq(userTotp.userId, userId), eq(userTotp.recoveryCodes, row.recoveryCodes)))
    );
    const after = await execGet(tx.select({ r: userTotp.recoveryCodes }).from(userTotp).where(eq(userTotp.userId, userId)));
    return after?.r === JSON.stringify(hashes);
  });
}

export async function verifyTotpForLogin(db: MayoDB, userId: string, code: string, nowMs: number = Date.now()): Promise<boolean> {
  if (looksLikeRecoveryCode(code)) return consumeRecoveryCode(db, userId, code);
  return consumeCode(db, userId, code, true, nowMs);
}

/**
 * Turns two-factor off. Answers what was there: 'enabled' (it was on),
 * 'pending' (an unfinished setup was cancelled) or 'none' (nothing to turn
 * off, so the caller must not send a "turned off" security notice).
 */
export async function disableTotp(db: MayoDB, userId: string): Promise<'enabled' | 'pending' | 'none'> {
  const row = await execGet(db.select({ enabled: userTotp.enabled }).from(userTotp).where(eq(userTotp.userId, userId)));
  if (!row) return 'none';
  await execRun(db.delete(userTotp).where(eq(userTotp.userId, userId)));
  return row.enabled ? 'enabled' : 'pending';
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

/** True while the account is paused. Only reads, so parallel guesses all see the lock. */
export async function isTotpLocked(userId: string, nowMs: number = Date.now()): Promise<boolean> {
  return (await getSharedState().peek('totp-lock', userId, nowMs)) !== null;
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
