/**
 * @module services/privacy/personal-data.ts
 * @description Personal-data export and erasure (tasks 126/127, #14/#111) plus form-submission
 * retention. Export gathers everything core holds about one email address — the account (never
 * password/token hashes or TOTP secrets), comments, form submissions holding that exact address,
 * authored posts and uploads (names only), sign-in sessions and credential names — and lets
 * plugins add their own data through the `privacy_export_data` filter. Erasure anonymises the
 * account, its comments and its editorial notes (the words stay, the person goes), deletes matching form submissions
 * and their stored uploads (the retention purge below does the same for old submissions),
 * revokes sessions and credentials, then fires `privacy_erase` so plugins erase what they hold.
 * Both actions are written to the audit log without the email address itself.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { MayoDB, schemaFor } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import {
  applicationPasswords, comments, formSubmissions, forms, mediaAssets, passkeys,
  passwordResetTokens, plugins as pluginsTable, posts, sessions, siteSettings, userTotp, users,
} from '../../db/schema.js';

import { pluginEngine } from '../plugins/plugin-engine.js';
import { deletePluginFile, isValidPluginFileName } from '../plugins/plugin-files.js';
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

/** The private folder form uploads live in (form-builder's stored files). */
const FORM_FILES_SLUG = 'form-builder';

/**
 * Stored upload names belonging to these submissions: a value naming its own
 * submission (`<submissionId>-…`) is one of the form builder's generated
 * names; anything else in the data is never treated as a file name, so a
 * typed value cannot point erasure at another submission's file. Read before
 * the rows go; the files themselves are removed only after the delete has
 * committed, so a rolled-back delete never loses a file its row still names.
 */
function storedFormFileNames(submissions: Array<{ id: string; data: unknown }>): string[] {
  const names = new Set<string>();
  const walk = (id: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (value.startsWith(`${id}-`) && isValidPluginFileName(value)) names.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(id, item);
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) walk(id, item);
    }
  };
  for (const submission of submissions) walk(submission.id, submission.data);
  return [...names];
}

function deleteStoredFormFiles(names: string[], siteDir?: string): void {
  for (const name of names) {
    try {
      deletePluginFile(FORM_FILES_SLUG, name, siteDir);
    } catch {
      // Already gone or not ours to remove; the rows are deleted either way.
    }
  }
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
  /** Revisions this person wrote (which post, its title then, when — the words are in the post). */
  revisions: Array<Record<string, unknown>>;
  /** Audit entries this person caused (action and target only; details can name other people). */
  auditEntries: Array<Record<string, unknown>>;
  /** How many of each kind, so the reader can check nothing was silently cut. */
  counts: Record<string, number>;
  /** Data core keeps in the visitor's own browser (never sent to the server); named so an export is complete. */
  browserData: Array<{ key: string; where: string; purpose: string }>;
  plugins: Record<string, unknown>;
  /** Plugins whose export handler threw; their data may be missing above. */
  pluginFailures: Array<{ plugin: string; error: string }>;
  /** Installed but switched-off plugins that declare privacy hooks: their held
   * data is NOT in this export, because a switched-off plugin cannot answer. */
  inactivePluginsWithPrivacyHooks: Array<{ slug: string; name: string }>;
}

/**
 * Installed plugins that are switched off yet declare privacy hooks
 * (`hooks:privacy_export_data` / `hooks:privacy_erase`). Their data cannot be
 * exported or erased while they are off, so export/erase must say so instead
 * of silently claiming completeness (tasks 126/127). Manifests are read from
 * the site plugins folder; a malformed one is skipped, never an error.
 */
export async function inactivePluginsWithPrivacyHooks(
  db: MayoDB,
  pluginsDir: string = join(getSiteDir(), 'plugins')
): Promise<Array<{ slug: string; name: string }>> {
  const rows = await execAll(db.select({ slug: pluginsTable.slug, isActive: pluginsTable.isActive }).from(pluginsTable));
  const active = new Set(rows.filter((r) => r.isActive).map((r) => r.slug));
  const out: Array<{ slug: string; name: string }> = [];
  if (!existsSync(pluginsDir)) return out;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || out.length >= 100) continue;
    try {
      const manifest = JSON.parse(readFileSync(join(pluginsDir, entry.name, 'plugin.json'), 'utf8')) as {
        slug?: unknown; name?: unknown; permissions?: unknown;
      };
      const slug = typeof manifest.slug === 'string' ? manifest.slug : entry.name;
      const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
      const declares = perms.some((x) => x === 'hooks:privacy_export_data' || x === 'hooks:privacy_erase');
      if (declares && !active.has(slug)) {
        out.push({ slug, name: typeof manifest.name === 'string' ? manifest.name : slug });
      }
    } catch {
      // A broken manifest holds no answerable data either; skip it.
    }
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** Cookies and browser storage core itself uses; themes/plugins may add their own. */
export const BROWSER_DATA_INVENTORY = [
  { key: 'mayo_consent', where: 'cookie', purpose: 'The visitor cookie-consent choice (accepted/declined), about six months.' },
  { key: 'mayo_consent_categories', where: 'cookie', purpose: 'Which optional cookie categories the visitor allowed, about six months.' },
  { key: 'mayo_session', where: 'cookie', purpose: 'Sign-in session for signed-in users (httpOnly; the name follows SESSION_COOKIE_NAME when the host set one).' },
  { key: 'mayo_visitor', where: 'cookie', purpose: 'Random visitor id, only on pages/routes of a plugin allowed one (for example a shop cart), 30 days.' },
  { key: 'mayo_pw_<postId>', where: 'cookie', purpose: 'Proof this browser unlocked one password-protected post (one cookie per post).' },
  { key: 'mayo.sidebar', where: 'localStorage', purpose: 'Admin sidebar open/collapsed preference.' },
  { key: 'mayo:draft:<postType>:<postId>', where: 'localStorage', purpose: 'Unsaved editor copy kept in this browser so a reload or lost sign-in does not lose the writing (dropped on save, sign-out, or after 14 days).' },
  { key: 'mayo.betaNoticeDismissed', where: 'localStorage', purpose: 'That the admin beta notice was dismissed.' },
  { key: 'mayo.adminView', where: 'localStorage', purpose: 'Chosen admin view/layout preference.' },
  { key: 'mayo-admin-language', where: 'localStorage', purpose: 'Chosen admin language.' },
  { key: 'mayo.dismissedUpdate.<version>', where: 'localStorage', purpose: 'That an update notice for that version was dismissed.' },
  { key: 'mayo.dismissedUpdateResult.<status>.<version>', where: 'localStorage', purpose: 'That an update-result notice was dismissed.' },
  { key: 'mayo.hiddenNotices', where: 'sessionStorage', purpose: 'Admin notices dismissed for this browser session.' },
  { key: 'mayo:saved-message', where: 'sessionStorage', purpose: 'One-line "saved" message shown after returning to the editor.' },
  { key: 'mayo.returnTo', where: 'sessionStorage', purpose: 'Admin page to return to after signing in.' },
  { key: 'mayo:setup-draft', where: 'sessionStorage', purpose: 'Setup wizard fields kept while installing (never the password); removed when setup finishes.' },
];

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
  const { postRevisions, auditLog } = schemaFor(db);
  const revisionRows = userId
    ? await execAll(
        db.select({ id: postRevisions.id, postId: postRevisions.postId, title: postRevisions.title, createdAt: postRevisions.createdAt })
          .from(postRevisions).where(eq(postRevisions.authorId, userId))
      )
    : [];
  const auditRows = userId
    ? await execAll(
        db.select({ at: auditLog.at, action: auditLog.action, targetType: auditLog.targetType, targetId: auditLog.targetId })
          .from(auditLog).where(eq(auditLog.actorId, userId))
      )
    : [];

  const { value: pluginData, failures: pluginFailures } = await pluginEngine.filters.applyReporting<Record<string, unknown>>(
    'privacy_export_data', {}, { email: norm(email), userId },
  );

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
    revisions: revisionRows as Array<Record<string, unknown>>,
    auditEntries: auditRows as Array<Record<string, unknown>>,
    counts: {
      comments: commentRows.length,
      formSubmissions: submissions.length,
      posts: postRows.length,
      media: mediaRows.length,
      sessions: sessionRows.length,
      revisions: revisionRows.length,
      auditEntries: auditRows.length,
    },
    browserData: BROWSER_DATA_INVENTORY,
    plugins: pluginData && typeof pluginData === 'object' ? (pluginData as Record<string, unknown>) : {},
    pluginFailures,
    inactivePluginsWithPrivacyHooks: await inactivePluginsWithPrivacyHooks(db),
  };
  await recordAudit(db, { actorId, action: 'privacy.exported', targetType: 'user', targetId: userId, details: { comments: result.comments.length, formSubmissions: submissions.length, pluginFailures: pluginFailures.map((f) => f.plugin) } });
  return result;
}

export interface EraseResult {
  /** Switched-off plugins with privacy hooks: their data was NOT erased. */
  inactivePluginsWithPrivacyHooks: Array<{ slug: string; name: string }>;
  email: string;
  userId: string | null;
  userAnonymised: boolean;
  commentsAnonymised: number;
  formSubmissionsDeleted: number;
  sessionsRevoked: number;
  /** Plugins whose erase handler threw; they may still hold data. Core erasure still happened. */
  pluginFailures: Array<{ plugin: string; error: string }>;
}

export async function erasePersonalData(
  db: MayoDB,
  email: string,
  options: { actorId?: string | null; siteDir?: string } = {},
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
  const storedFiles = storedFormFileNames(submissions);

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
      // Saved content-list views are the person's own settings row.
      const settings = schemaFor(db).siteSettings;
      await execRun(tx.delete(settings).where(eq(settings.key, `content_saved_views:${userId}`)));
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

  // The rows are gone for good now, so their stored uploads go too.
  deleteStoredFormFiles(storedFiles, options.siteDir);

  // Plugins erase what they hold; awaited so the answer means it is done.
  const pluginFailures = await pluginEngine.hooks.emitReporting('privacy_erase', { email: norm(email), userId });
  const result: EraseResult = {
    inactivePluginsWithPrivacyHooks: await inactivePluginsWithPrivacyHooks(db),
    email: norm(email),
    userId,
    userAnonymised: Boolean(userId),
    commentsAnonymised: commentRows.length,
    formSubmissionsDeleted: submissions.length,
    sessionsRevoked: sessionRows.length,
    pluginFailures,
  };
  await recordAudit(db, {
    actorId: options.actorId ?? null, action: 'privacy.erased', targetType: 'user', targetId: userId,
    details: { comments: result.commentsAnonymised, formSubmissions: result.formSubmissionsDeleted, pluginFailures: pluginFailures.map((f) => f.plugin) },
  });
  return result;
}

/**
 * Deletes form submissions older than `days` (0 or less keeps everything),
 * with their stored uploads. Returns how many went.
 */
export async function purgeOldFormSubmissions(db: MayoDB, days: number, now: Date = new Date(), siteDir?: string): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - Math.floor(days) * 86_400_000).toISOString();
  const old = await execAll(
    db.select({ id: formSubmissions.id, dataJson: formSubmissions.dataJson })
      .from(formSubmissions).where(lt(formSubmissions.createdAt, cutoff)),
  );
  if (!old.length) return 0;
  const storedFiles = storedFormFileNames(old.map((row) => {
    let data: unknown = null;
    try { data = JSON.parse(row.dataJson); } catch { data = row.dataJson; }
    return { id: row.id, data };
  }));
  await execRun(db.delete(formSubmissions).where(inArray(formSubmissions.id, old.map((r) => r.id))));
  deleteStoredFormFiles(storedFiles, siteDir);
  return old.length;
}

/** Clears comment IP addresses older than `days` (0 keeps forever); comments stay. Returns rows cleared. */
export async function anonymiseOldCommentIps(db: MayoDB, days: number, now: Date = new Date()): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - Math.floor(days) * 86_400_000).toISOString();
  const old = await execAll(db.select({ id: comments.id }).from(comments)
    .where(and(lt(comments.createdAt, cutoff), sql`${comments.ipAddress} IS NOT NULL`)));
  if (!old.length) return 0;
  await execRun(db.update(comments).set({ ipAddress: null }).where(inArray(comments.id, old.map((r) => r.id))));
  return old.length;
}

/** Deletes spam/trash comments older than `days` (0 keeps forever). Approved/pending are never touched. */
export async function purgeOldSpamComments(db: MayoDB, days: number, now: Date = new Date()): Promise<number> {
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - Math.floor(days) * 86_400_000).toISOString();
  const old = await execAll(db.select({ id: comments.id }).from(comments)
    .where(and(lt(comments.createdAt, cutoff), inArray(comments.status, ['spam', 'trash']))));
  if (!old.length) return 0;
  await execRun(db.delete(comments).where(inArray(comments.id, old.map((r) => r.id))));
  return old.length;
}

/** Daily sweep applying the retention settings. Returns a stop function. */
export function startPrivacyRetention(getDb: () => MayoDB, intervalMs: number = 24 * 60 * 60 * 1000): () => void {
  const sweep = () => {
    void (async () => {
      const db = getDb();
      const readDays = async (key: string) => Number(
        (await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, key))))?.value ?? 0,
      );
      await purgeOldFormSubmissions(db, await readDays('form_submission_retention_days'));
      await anonymiseOldCommentIps(db, await readDays('comment_ip_retention_days'));
      await purgeOldSpamComments(db, await readDays('comment_spam_retention_days'));
    })().catch((err) => console.error('[privacy] retention failed:', err instanceof Error ? err.message : err));
  };
  const first = setTimeout(sweep, 90_000);
  first.unref();
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
