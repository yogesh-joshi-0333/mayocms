/**
 * @module services/privacy/personal-data.ts
 * @description Personal-data export and erasure (tasks 126/127, #14/#111) plus form-submission
 * retention. Export gathers everything core holds about one email address — the account (never
 * password/token hashes or TOTP secrets), comments, form submissions holding that exact address,
 * authored posts and uploads (names only), sign-in sessions and credential names — and lets
 * plugins add their own data through the `privacy_export_data` filter. Erasure anonymises the
 * account, its comments and its editorial notes (the words stay, the person goes), deletes matching form submissions,
 * revokes sessions and credentials, then fires `privacy_erase` so plugins erase what they hold.
 * Both actions are written to the audit log without the email address itself.
 */

import { randomBytes } from 'node:crypto';
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import {
  applicationPasswords, comments, formSubmissions, forms, mediaAssets, passkeys,
  passwordResetTokens, posts, sessions, siteSettings, userTotp, users,
} from '../../db/schema.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { recordAudit } from '../audit/audit-log-service.js';
import { anonymiseLifecycleUser, lifecycleDataOfUser } from '../content/content-lifecycle.js';

export class PrivacyError extends Error {
  constructor(public code: string, message: string, public httpStatus = 422) {
    super(message);
  }
}

const DELETED_NAME = 'Deleted user';
const DELETED_EMAIL = 'deleted@deleted.invalid';

function norm(email: string): string {
  return email.trim().toLowerCase();
}

async function findUser(db: MayoDB, email: string) {
  return execGet(db.select().from(users).where(sql`lower(${users.email}) = ${norm(email)}`));
}

const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/**
 * True when a parsed form submission holds this exact address: a field equal to it, or a
 * message naming it as a whole address. Never a substring match — erasing jo@gmail.com must
 * not touch bajo@gmail.com, nor jo@gmail.com.evil.example.
 */
function holdsExactEmail(value: unknown, email: string): boolean {
  if (typeof value === 'string') {
    if (value.trim().toLowerCase() === email) return true;
    return (value.match(EMAIL_IN_TEXT) ?? []).some((found) => found.toLowerCase() === email);
  }
  if (Array.isArray(value)) return value.some((v) => holdsExactEmail(v, email));
  if (value && typeof value === 'object') return Object.values(value).some((v) => holdsExactEmail(v, email));
  return false;
}

async function matchingSubmissions(db: MayoDB, email: string) {
  const rows = await execAll(db.select().from(formSubmissions));
  const formRows = await execAll(db.select({ id: forms.id, slug: forms.slug, name: forms.name }).from(forms));
  const formById = new Map(formRows.map((f) => [f.id, f]));
  return rows
    .map((row) => {
      let data: unknown = null;
      try { data = JSON.parse(row.dataJson); } catch { data = row.dataJson; }
      return { row, data };
    })
    .filter(({ data }) => holdsExactEmail(data, norm(email)))
    .map(({ row, data }) => ({
      id: row.id,
      form: formById.get(row.formId)?.slug ?? row.formId,
      data,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt,
    }));
}

async function matchingComments(db: MayoDB, email: string, userId: string | null) {
  const byEmail = sql`lower(${comments.authorEmail}) = ${norm(email)}`;
  return execAll(db.select().from(comments).where(userId ? or(byEmail, eq(comments.userId, userId)) : byEmail));
}

export interface PersonalDataExport {
  generatedAt: string;
  subject: { email: string; userId: string | null };
  user: Record<string, unknown> | null;
  comments: Array<Record<string, unknown>>;
  formSubmissions: Array<Record<string, unknown>>;
  posts: Array<Record<string, unknown>>;
  media: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  applicationPasswords: Array<Record<string, unknown>>;
  passkeys: Array<Record<string, unknown>>;
  twoFactorEnabled: boolean;
  assignments: Array<Record<string, unknown>>;
  reviewComments: Array<Record<string, unknown>>;
  plugins: Record<string, unknown>;
}

export async function exportPersonalData(db: MayoDB, email: string, actorId: string | null = null): Promise<PersonalDataExport> {
  const user = await findUser(db, email);
  const userId = user?.id ?? null;
  const [commentRows, submissions] = await Promise.all([
    matchingComments(db, email, userId),
    matchingSubmissions(db, email),
  ]);
  const postRows = userId
    ? await execAll(db.select({ id: posts.id, postTypeSlug: posts.postTypeSlug, title: posts.title, slug: posts.slug, status: posts.status, createdAt: posts.createdAt, updatedAt: posts.updatedAt }).from(posts).where(eq(posts.authorId, userId)))
    : [];
  const mediaRows = userId
    ? await execAll(db.select({ id: mediaAssets.id, originalName: mediaAssets.originalName, mimeType: mediaAssets.mimeType, createdAt: mediaAssets.createdAt }).from(mediaAssets).where(eq(mediaAssets.uploadedBy, userId)))
    : [];
  const sessionRows = userId
    ? await execAll(db.select({ ipAddress: sessions.ipAddress, userAgent: sessions.userAgent, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.userId, userId)))
    : [];
  const appPwRows = userId
    ? await execAll(db.select({ name: applicationPasswords.name, createdAt: applicationPasswords.createdAt, lastUsedAt: applicationPasswords.lastUsedAt }).from(applicationPasswords).where(eq(applicationPasswords.userId, userId)))
    : [];
  const passkeyRows = userId
    ? await execAll(db.select({ name: passkeys.name, createdAt: passkeys.createdAt }).from(passkeys).where(eq(passkeys.userId, userId)))
    : [];
  const totp = userId ? await execGet(db.select({ enabled: userTotp.enabled }).from(userTotp).where(eq(userTotp.userId, userId))) : undefined;

  const editorial = userId ? await lifecycleDataOfUser(db, userId) : { assignments: [], reviewComments: [] };

  const pluginData = await pluginEngine.filters.apply<Record<string, unknown>>(
    'privacy_export_data', {}, { email: norm(email), userId },
  ).catch(() => ({}));

  const result: PersonalDataExport = {
    generatedAt: new Date().toISOString(),
    subject: { email: norm(email), userId },
    user: user
      ? { id: user.id, username: user.username, email: user.email, displayName: user.displayName, avatarUrl: user.avatarUrl, roleId: user.roleId, status: user.status, createdAt: user.createdAt, updatedAt: user.updatedAt }
      : null,
    comments: commentRows.map((c) => ({ id: c.id, postId: c.postId, authorName: c.authorName, authorEmail: c.authorEmail, content: c.content, status: c.status, ipAddress: c.ipAddress, createdAt: c.createdAt })),
    formSubmissions: submissions,
    posts: postRows as Array<Record<string, unknown>>,
    media: mediaRows as Array<Record<string, unknown>>,
    sessions: sessionRows as Array<Record<string, unknown>>,
    applicationPasswords: appPwRows as Array<Record<string, unknown>>,
    passkeys: passkeyRows as Array<Record<string, unknown>>,
    twoFactorEnabled: Boolean(totp?.enabled),
    ...editorial,
    plugins: pluginData && typeof pluginData === 'object' ? (pluginData as Record<string, unknown>) : {},
  };
  await recordAudit(db, { actorId, action: 'privacy.exported', targetType: 'user', targetId: userId, details: { comments: result.comments.length, formSubmissions: submissions.length } });
  return result;
}

export interface EraseResult {
  email: string;
  userId: string | null;
  userAnonymised: boolean;
  commentsAnonymised: number;
  formSubmissionsDeleted: number;
  sessionsRevoked: number;
}

export async function erasePersonalData(
  db: MayoDB,
  email: string,
  options: { actorId?: string | null } = {},
): Promise<EraseResult> {
  const user = await findUser(db, email);
  if (user && options.actorId && user.id === options.actorId) {
    throw new PrivacyError('PRIVACY_SELF_ERASE', 'You cannot erase your own account. Ask another admin, or use the server command line.');
  }
  if (user?.roleId === 'super-admin') {
    // Another ACTIVE super-admin must remain: suspended or already-erased
    // super-admin rows cannot sign in, so they do not count (same rule as
    // demoting/suspending a super-admin in routes/users.ts).
    const other = await execGet(
      db.select({ id: users.id }).from(users)
        .where(and(eq(users.roleId, 'super-admin'), eq(users.status, 'active'), ne(users.id, user.id))),
    );
    if (!other) {
      throw new PrivacyError('PRIVACY_LAST_SUPER_ADMIN', 'This is the only super admin; erasing it would lock everyone out. Make another super admin first.');
    }
  }
  const userId = user?.id ?? null;
  const commentRows = await matchingComments(db, email, userId);
  const submissions = await matchingSubmissions(db, email);
  const sessionRows = userId
    ? await execAll(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId)))
    : [];

  await execTransaction(db, async (tx) => {
    if (commentRows.length) {
      await execRun(tx.update(comments)
        .set({ authorName: DELETED_NAME, authorEmail: DELETED_EMAIL, ipAddress: null, userId: null })
        .where(inArray(comments.id, commentRows.map((c) => c.id))));
    }
    if (submissions.length) {
      await execRun(tx.delete(formSubmissions).where(inArray(formSubmissions.id, submissions.map((s) => s.id))));
    }
    if (userId) {
      await execRun(tx.delete(sessions).where(eq(sessions.userId, userId)));
      await execRun(tx.delete(applicationPasswords).where(eq(applicationPasswords.userId, userId)));
      await execRun(tx.delete(passkeys).where(eq(passkeys.userId, userId)));
      await execRun(tx.delete(userTotp).where(eq(userTotp.userId, userId)));
      await anonymiseLifecycleUser(tx, userId, DELETED_NAME);
      await execRun(tx.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, userId)));
      await execRun(tx.update(users).set({
        username: `deleted-${userId.slice(0, 8)}`,
        email: `deleted-${userId}@deleted.invalid`,
        displayName: DELETED_NAME,
        avatarUrl: null,
        status: 'suspended',
        // Not a valid Argon2 hash, so no password can ever match it.
        passwordHash: `!erased!${randomBytes(24).toString('hex')}`,
        updatedAt: new Date().toISOString(),
      }).where(eq(users.id, userId)));
    }
  });

  // Plugins erase what they hold; awaited so the answer means it is done.
  await pluginEngine.hooks.emit('privacy_erase', { email: norm(email), userId });
  const result: EraseResult = {
    email: norm(email),
    userId,
    userAnonymised: Boolean(userId),
    commentsAnonymised: commentRows.length,
    formSubmissionsDeleted: submissions.length,
    sessionsRevoked: sessionRows.length,
  };
  await recordAudit(db, {
    actorId: options.actorId ?? null, action: 'privacy.erased', targetType: 'user', targetId: userId,
    details: { comments: result.commentsAnonymised, formSubmissions: result.formSubmissionsDeleted },
  });
  return result;
}

/** Deletes form submissions older than `days` (0 or less keeps everything). Returns how many went. */
export async function purgeOldFormSubmissions(db: MayoDB, days: number, now: Date = new Date()): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - Math.floor(days) * 86_400_000).toISOString();
  const old = await execAll(db.select({ id: formSubmissions.id }).from(formSubmissions).where(lt(formSubmissions.createdAt, cutoff)));
  if (!old.length) return 0;
  await execRun(db.delete(formSubmissions).where(inArray(formSubmissions.id, old.map((r) => r.id))));
  return old.length;
}

/** Daily sweep applying the form_submission_retention_days setting. Returns a stop function. */
export function startPrivacyRetention(getDb: () => MayoDB, intervalMs: number = 24 * 60 * 60 * 1000): () => void {
  const sweep = () => {
    void (async () => {
      const db = getDb();
      const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'form_submission_retention_days')));
      await purgeOldFormSubmissions(db, Number(row?.value ?? 0));
    })().catch((err) => console.error('[privacy] retention failed:', err instanceof Error ? err.message : err));
  };
  const first = setTimeout(sweep, 90_000);
  first.unref();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
