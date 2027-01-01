/**
 * @module services/auth/password-reset.ts
 * @description Email-based password reset with one-time, hashed, expiring tokens.
 *
 * - request: always succeeds from the caller's view (no account enumeration); if the
 *   account exists and is active, a 1-hour token is emailed and older tokens are revoked.
 * - confirm: token must exist, be unused and unexpired; the password is replaced, the token
 *   is consumed and every session of that user is revoked.
 */

import { plainIssueMessage } from '../../http/validation-message.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { applicationPasswords, passwordResetTokens, sessions, users } from '../../db/schema.js';
import { execAll, execGet, execRun, execTransaction, execUpdateReturning } from '../../db/async-adapter.js';
import { AuthError, cleanupExpiredAuthTokens } from './auth-service.js';

export { cleanupExpiredAuthTokens };
import { hashPassword } from './password.js';
import { sendMail } from '../email/mailer.js';
import { notifyCredentialChange } from './credential-notice.js';

export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
/** Invitation links stay valid for 7 days. */
export const INVITE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const NewPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(100)
  .regex(/[a-z]/, 'Password must contain a lowercase letter')
  .regex(/[A-Z]/, 'Password must contain an uppercase letter')
  .regex(/[0-9]/, 'Password must contain a number');

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function requestPasswordReset(
  db: MayoDB,
  identifier: string,
  options: { siteUrl: string; siteName?: string; now?: Date }
): Promise<{ emailed: boolean }> {
  // Same matching as login: username or email, in any letter case.
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) return { emailed: false };

  const user = await execGet(
    db
      .select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status })
      .from(users)
      .where(or(sql`lower(${users.email}) = ${normalized}`, sql`lower(${users.username}) = ${normalized}`))
  );
  if (!user || user.status !== 'active') return { emailed: false };

  const now = options.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  await execTransaction(db, async (tx) => {
    // Only the newest reset link works. A verification link mailed earlier is
    // a different promise and keeps working.
    await execRun(
      tx
        .delete(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.userId, user.id),
            eq(passwordResetTokens.purpose, 'password_reset'),
            isNull(passwordResetTokens.usedAt)
          )
        )
    );
    await execRun(
      tx.insert(passwordResetTokens).values({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS).toISOString(),
      })
    );
  });

  const base = options.siteUrl.replace(/\/+$/, '');
  const link = `${base}/admin/reset-password?token=${encodeURIComponent(token)}`;
  const site = options.siteName?.trim() || 'Mayo';
  const result = await sendMail({
    to: user.email,
    subject: `Reset your ${site} password`,
    text: [
      `Hi ${user.displayName},`,
      '',
      `Someone asked to reset the password for your ${site} account.`,
      'Open this link within 1 hour to choose a new password:',
      '',
      link,
      '',
      "If you didn't ask for this, ignore this email; your password won't change.",
    ].join('\n'),
  });
  return { emailed: result.sent };
}

/**
 * Emails an invited (status "pending") user a link to set their password. Uses the reset-token
 * table with a 7-day expiry; setting the password activates the account. Returns the link so an
 * admin can share it when email isn't configured.
 */
export async function createInvite(
  db: MayoDB,
  user: { id: string; email: string; displayName: string },
  options: {
    siteUrl: string; siteName?: string; invitedBy?: string; now?: Date; signup?: boolean;
    /** Write the token row before returning, but send the mail in the background (`emailed` is then false = unknown). */
    backgroundMail?: boolean;
  }
): Promise<{ emailed: boolean; link: string }> {
  const now = options.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  await execTransaction(db, async (tx) => {
    // A fresh invitation replaces the old invitation/reset link. A sign-up
    // takeover (options.signup) also kills the stale verification link it
    // replaces, or that old link would activate the taken-over account.
    await execRun(
      tx
        .delete(passwordResetTokens)
        .where(
          options.signup
            ? and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt))
            : and(
                eq(passwordResetTokens.userId, user.id),
                eq(passwordResetTokens.purpose, 'password_reset'),
                isNull(passwordResetTokens.usedAt)
              )
        )
    );
    await execRun(
      tx.insert(passwordResetTokens).values({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(now.getTime() + INVITE_TOKEN_TTL_MS).toISOString(),
      })
    );
  });
  const link = `${options.siteUrl.replace(/\/+$/, '')}/admin/reset-password?token=${encodeURIComponent(token)}&invite=1`;
  const site = options.siteName?.trim() || 'Mayo';
  const mail = sendMail({
    to: user.email,
    subject: options.signup ? `Finish your sign-up on ${site}` : `You're invited to ${site}`,
    text: [
      `Hi ${user.displayName},`,
      '',
      options.signup ? `Somebody signed up on ${site} with this email address.` : `${options.invitedBy ?? 'An administrator'} invited you to ${site}.`,
      options.signup
        ? 'If that was you, open this link within 7 days to choose your password and activate the account. If not, ignore this email; nothing is activated.'
        : 'Open this link within 7 days to choose your password and sign in:',
      '',
      link,
    ].join('\n'),
  }).catch(() => ({ sent: false }));
  if (options.backgroundMail) {
    void mail;
    return { emailed: false, link };
  }
  const result = await mail;
  return { emailed: result.sent, link };
}

export async function confirmPasswordReset(
  db: MayoDB,
  token: string,
  newPassword: string,
  now: Date = new Date()
): Promise<{ userId: string; activated: boolean; endedAppPasswords: number }> {
  const parsed = NewPasswordSchema.safeParse(newPassword);
  if (!parsed.success) {
    throw new AuthError('WEAK_PASSWORD', plainIssueMessage(parsed.error.issues[0]!, 'The password'), 400);
  }

  const row = await execGet(
    db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, hashToken(token)))
  );
  if (!row || row.purpose !== 'password_reset' || row.usedAt || new Date(row.expiresAt).getTime() <= now.getTime()) {
    throw new AuthError('INVALID_RESET_TOKEN', 'This link is invalid, was used already or has expired. Ask for a new one.', 400);
  }

  const passwordHash = await hashPassword(parsed.data);
  const before = await execGet(
    db.select({ status: users.status, email: users.email, displayName: users.displayName }).from(users).where(eq(users.id, row.userId))
  );
  let endedAppPasswords = 0;
  await execTransaction(db, async (tx) => {
    // Consume the token with one conditional UPDATE: of two parallel requests only one matches
    // `used_at IS NULL` (a read-then-write check can let both through under READ COMMITTED).
    const usedAt = now.toISOString();
    const consumed = await execUpdateReturning(
      tx
        .update(passwordResetTokens)
        .set({ usedAt })
        .where(and(eq(passwordResetTokens.id, row.id), isNull(passwordResetTokens.usedAt))),
      () =>
        tx
          .select({ id: passwordResetTokens.id })
          .from(passwordResetTokens)
          .where(and(eq(passwordResetTokens.id, row.id), eq(passwordResetTokens.usedAt, usedAt)))
    );
    if (!consumed) {
      throw new AuthError('INVALID_RESET_TOKEN', 'This link is invalid, was used already or has expired. Ask for a new one.', 400);
    }
    await execRun(
      tx.update(users).set({ passwordHash, updatedAt: now.toISOString() }).where(eq(users.id, row.userId))
    );
    // Accepting an invitation activates the account (suspended accounts never get tokens).
    await execRun(
      tx.update(users).set({ status: 'active' }).where(and(eq(users.id, row.userId), eq(users.status, 'pending')))
    );
    await execRun(tx.delete(sessions).where(eq(sessions.userId, row.userId)));
    // A reset is what a person does when somebody else may hold a secret: application passwords end too.
    const apps = await execAll(tx.select({ id: applicationPasswords.id }).from(applicationPasswords).where(eq(applicationPasswords.userId, row.userId)));
    endedAppPasswords = apps.length;
    if (apps.length > 0) await execRun(tx.delete(applicationPasswords).where(eq(applicationPasswords.userId, row.userId)));
    // Any other reset/invite link for this account dies with the password change.
    await execRun(
      tx
        .delete(passwordResetTokens)
        .where(
          and(
            eq(passwordResetTokens.userId, row.userId),
            eq(passwordResetTokens.purpose, 'password_reset'),
            isNull(passwordResetTokens.usedAt)
          )
        )
    );
  });
  // The owner hears about it even though the link came from their mailbox:
  // a shared or forwarded mailbox must not change a password silently.
  if (before) notifyCredentialChange(before, 'password');
  return { userId: row.userId, activated: before?.status === 'pending', endedAppPasswords };
}

export async function sendEmailVerification(
  db: MayoDB,
  user: { id: string; email: string; displayName: string },
  options: {
    siteUrl: string; siteName?: string; now?: Date;
    /** Write the token row before returning, but send the mail in the background (`emailed` is then false = unknown). */
    backgroundMail?: boolean;
  }
): Promise<{ emailed: boolean; link: string }> {
  const now = options.now ?? new Date();
  const token = randomBytes(32).toString('base64url');
  await execTransaction(db, async (tx) => {
    await execRun(
      tx
        .delete(passwordResetTokens)
        .where(and(eq(passwordResetTokens.userId, user.id), eq(passwordResetTokens.purpose, 'email_verification'), isNull(passwordResetTokens.usedAt)))
    );
    await execRun(
      tx.insert(passwordResetTokens).values({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashToken(token),
        purpose: 'email_verification',
        expiresAt: new Date(now.getTime() + INVITE_TOKEN_TTL_MS).toISOString(),
      })
    );
  });

  const link = `${options.siteUrl.replace(/\/+$/, '')}/login?verify=1&token=${encodeURIComponent(token)}`;
  const site = options.siteName?.trim() || 'Mayo';
  const mail = sendMail({
    to: user.email,
    subject: `Verify your email for ${site}`,
    text: [
      `Hi ${user.displayName},`,
      '',
      `Thanks for signing up on ${site}.`,
      'Open this link to verify your email address and activate your account:',
      '',
      link,
    ].join('\n'),
  }).catch(() => ({ sent: false }));
  if (options.backgroundMail) {
    void mail;
    return { emailed: false, link };
  }
  const result = await mail;
  return { emailed: result.sent, link };
}

/** Sets the address and drops links that were mailed to the old one. The caller has checked who is asking. */
export async function changeEmail(db: MayoDB, userId: string, newEmail: string, now: Date = new Date()): Promise<void> {
  await applyEmailChange(db, userId, newEmail, now);
}

/** Consumes the given link first (one conditional UPDATE), so of two parallel opens only one changes the address. */
async function applyEmailChange(db: MayoDB, userId: string, newEmail: string, now: Date, consumeTokenId?: string): Promise<void> {
  const email = newEmail.trim().toLowerCase();
  const user = await execGet(db.select().from(users).where(eq(users.id, userId)));
  if (!user) return;
  if (!consumeTokenId && user.email.toLowerCase() === email) return;
  await execTransaction(db, async (tx) => {
    if (consumeTokenId && !(await consumeToken(tx, consumeTokenId, now))) {
      throw new AuthError('INVALID_VERIFICATION_TOKEN', 'This verification link is invalid or has expired.', 400);
    }
    if (user.email.toLowerCase() === email) return;
    if (await execGet(tx.select({ id: users.id }).from(users).where(and(sql`lower(${users.email}) = ${email}`, ne(users.id, userId))))) {
      throw new AuthError('EMAIL_TAKEN', 'Another account already uses this email address.', 409);
    }
    await execRun(tx.update(users).set({ email, updatedAt: now.toISOString() }).where(eq(users.id, userId)));
    await execRun(tx.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt))));
  });
  if (user.email.toLowerCase() !== email) notifyCredentialChange(user, 'email');
}

/** Marks a token used only if it is still unused; true when this call won. */
async function consumeToken(tx: MayoDB, id: string, now: Date): Promise<boolean> {
  const usedAt = now.toISOString();
  const consumed = await execUpdateReturning(
    tx.update(passwordResetTokens).set({ usedAt }).where(and(eq(passwordResetTokens.id, id), isNull(passwordResetTokens.usedAt))),
    () =>
      tx
        .select({ id: passwordResetTokens.id })
        .from(passwordResetTokens)
        .where(and(eq(passwordResetTokens.id, id), eq(passwordResetTokens.usedAt, usedAt)))
  );
  return Boolean(consumed);
}

/** Mails a link to the new address; the account changes only when it is opened. The token carries the address, its hash protects both. */
export async function requestEmailChange(
  db: MayoDB,
  user: { id: string; displayName: string },
  newEmail: string,
  options: { siteUrl: string; siteName: string }
): Promise<void> {
  const email = newEmail.trim().toLowerCase();
  const token = `${randomBytes(32).toString('base64url')}.${Buffer.from(email).toString('base64url')}`;
  await execTransaction(db, async (tx) => {
    await execRun(
      tx
        .delete(passwordResetTokens)
        .where(and(eq(passwordResetTokens.userId, user.id), eq(passwordResetTokens.purpose, 'email_verification'), isNull(passwordResetTokens.usedAt)))
    );
    await execRun(
      tx.insert(passwordResetTokens).values({
        id: randomUUID(),
        userId: user.id,
        tokenHash: hashToken(token),
        purpose: 'email_verification',
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString(),
      })
    );
  });
  const result = await sendMail({
    to: email,
    subject: `Confirm your new email for ${options.siteName}`,
    text: [
      `Hi ${user.displayName},`,
      '',
      `Open this link within one hour to use this address for your account on ${options.siteName}:`,
      '',
      `${options.siteUrl.replace(/\/+$/, '')}/login?verify=1&token=${encodeURIComponent(token)}`,
      '',
      'If you did not ask for this, ignore this email. Nothing changes.',
    ].join('\n'),
  });
  if (!result.sent) throw new AuthError('EMAIL_NOT_SENT', 'The email could not be sent. Check the address or try again later.', 502);
}

export async function verifyEmailToken(
  db: MayoDB,
  token: string,
  now: Date = new Date()
): Promise<{ userId: string; newEmail?: string }> {
  const row = await execGet(
    db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, hashToken(token)))
  );
  if (!row || row.purpose !== 'email_verification' || row.usedAt || new Date(row.expiresAt).getTime() <= now.getTime()) {
    throw new AuthError('INVALID_VERIFICATION_TOKEN', 'This verification link is invalid or has expired.', 400);
  }

  // A switched-off account spends no link: the same link works again if an
  // administrator switches the account back on before it expires.
  const owner = await execGet(db.select({ status: users.status }).from(users).where(eq(users.id, row.userId)));
  if (owner?.status === 'suspended') {
    throw new AuthError(
      'AUTH_ACCOUNT_DISABLED',
      'This account is switched off. Ask a site administrator to switch it back on, then open the link again.',
      403
    );
  }

  const encodedEmail = token.split('.')[1];
  if (encodedEmail) {
    const newEmail = Buffer.from(encodedEmail, 'base64url').toString();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail.length > 254) {
      throw new AuthError('INVALID_VERIFICATION_TOKEN', 'This verification link is invalid or has expired.', 400);
    }
    await applyEmailChange(db, row.userId, newEmail, now, row.id); // consumes this link atomically
    return { userId: row.userId, newEmail };
  }

  await execTransaction(db, async (tx) => {
    const usedAt = now.toISOString();
    const consumed = await execUpdateReturning(
      tx
        .update(passwordResetTokens)
        .set({ usedAt })
        .where(and(eq(passwordResetTokens.id, row.id), isNull(passwordResetTokens.usedAt))),
      () =>
        tx
          .select({ id: passwordResetTokens.id })
          .from(passwordResetTokens)
          .where(and(eq(passwordResetTokens.id, row.id), eq(passwordResetTokens.usedAt, usedAt)))
    );
    if (!consumed) {
      throw new AuthError('INVALID_VERIFICATION_TOKEN', 'This verification link is invalid or has expired.', 400);
    }
    await execRun(
      tx.update(users).set({ status: 'active', updatedAt: now.toISOString() }).where(and(eq(users.id, row.userId), eq(users.status, 'pending')))
    );
  });
  return { userId: row.userId };
}
