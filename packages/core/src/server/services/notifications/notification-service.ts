/**
 * @module services/notifications/notification-service.ts
 * @description Notification centre (tasks 79/80): the admin bell, per-person
 * preferences, instant email, a daily digest and one-click unsubscribe.
 *
 * Rules:
 * - A category the person turned off in-app AND by email creates no row.
 * - Email never fails the caller: a failed send is recorded as
 *   email_state='failed' and the bell row still stands.
 * - The unsubscribe link is signed (HMAC over user + category, key kept in
 *   site_settings like the preview secret) and works without login; it only
 *   ever turns email off for that one category.
 * - Links stored on rows are site-relative admin paths, never absolute URLs
 *   supplied by a caller, so a notification cannot point off-site.
 */

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { getEnvConfig } from '../../config/env.js';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import { getBrandName } from '../system/brand.js';

export const NOTIFICATION_CATEGORIES = ['system', 'jobs', 'comments', 'updates'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export type EmailMode = 'instant' | 'digest' | 'off';

export interface NotificationPreference {
  category: NotificationCategory;
  inApp: boolean;
  emailMode: EmailMode;
}

export const DEFAULT_PREFERENCE: Omit<NotificationPreference, 'category'> = { inApp: true, emailMode: 'instant' };

export function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

/** Only same-site paths may be stored as a notification link. */
export function safeNotificationLink(link: string | null | undefined): string | null {
  if (!link) return null;
  const trimmed = link.trim();
  // Control characters and an encoded backslash/slash right after the first
  // slash are refused too: some clients decode them back into a host change.
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\s\\\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (/^\/%(?:2f|5c)/i.test(trimmed)) return null;
  return trimmed.slice(0, 500);
}

export async function getPreferences(db: MayoDB, userId: string): Promise<NotificationPreference[]> {
  const { notificationPreferences } = schemaFor(db);
  const rows = await execAll(
    db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)),
  ) as Array<{ category: string; inApp: boolean | number; emailMode: string }>;
  const byCategory = new Map(rows.map((r) => [r.category, r]));
  return NOTIFICATION_CATEGORIES.map((category) => {
    const row = byCategory.get(category);
    return row
      ? { category, inApp: Boolean(row.inApp), emailMode: (['instant', 'digest', 'off'].includes(row.emailMode) ? row.emailMode : 'instant') as EmailMode }
      : { category, ...DEFAULT_PREFERENCE };
  });
}

export async function setPreference(
  db: MayoDB,
  userId: string,
  category: NotificationCategory,
  patch: Partial<Omit<NotificationPreference, 'category'>>,
): Promise<NotificationPreference> {
  const { notificationPreferences } = schemaFor(db);
  const current = (await getPreferences(db, userId)).find((p) => p.category === category)!;
  const next: NotificationPreference = {
    category,
    inApp: patch.inApp ?? current.inApp,
    emailMode: patch.emailMode ?? current.emailMode,
  };
  const now = new Date().toISOString();
  await execRun(
    db.insert(notificationPreferences).values({
      userId, category, inApp: next.inApp, emailMode: next.emailMode, updatedAt: now,
    }).onConflictDoUpdate({
      target: [notificationPreferences.userId, notificationPreferences.category],
      set: { inApp: next.inApp, emailMode: next.emailMode, updatedAt: now },
    }),
  );
  return next;
}

async function getUnsubscribeSecret(db: MayoDB): Promise<string> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'notification_unsubscribe_secret')));
  if (row?.value) return row.value;
  const secret = randomBytes(32).toString('hex');
  try {
    await execRun(db.insert(siteSettings).values({ key: 'notification_unsubscribe_secret', value: secret, isPublic: false }));
  } catch {
    // Another request won the insert race; re-read below.
  }
  const stored = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'notification_unsubscribe_secret')));
  return stored?.value ?? secret;
}

function sign(secret: string, userId: string, category: string): string {
  return createHmac('sha256', secret).update(`unsubscribe:${userId}:${category}`).digest('base64url');
}

/** Absolute one-click unsubscribe address for one person + category. */
export async function unsubscribeUrl(db: MayoDB, userId: string, category: NotificationCategory): Promise<string> {
  const base = getEnvConfig().SITE_URL.replace(/\/+$/, '');
  const token = sign(await getUnsubscribeSecret(db), userId, category);
  const params = new URLSearchParams({ user: userId, category, token });
  return `${base}/api/v1/notifications/unsubscribe?${params.toString()}`;
}

/** Turns email off for that category when the signature is right; false otherwise. */
export async function applyUnsubscribe(
  db: MayoDB,
  userId: string,
  category: string,
  token: string,
): Promise<boolean> {
  if (!isNotificationCategory(category) || !userId || !token) return false;
  const expected = Buffer.from(sign(await getUnsubscribeSecret(db), userId, category));
  const given = Buffer.from(token);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
  // The link outlives the account: a deleted person's old link is refused
  // plainly instead of failing on the preference row's foreign key.
  const { users } = schemaFor(db);
  const user = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, userId)));
  if (!user) return false;
  await setPreference(db, userId, category, { emailMode: 'off' });
  return true;
}

export interface NotifyInput {
  userIds: string[];
  category: NotificationCategory;
  title: string;
  body?: string;
  link?: string | null;
}

export interface NotifyResult {
  created: number;
  emailed: number;
  skipped: number;
}

/**
 * Creates bell rows (and instant email / digest markers) for each person,
 * honouring their preference for the category. Never throws for a mail
 * failure; a database failure still propagates to the caller.
 */
export async function notify(db: MayoDB, input: NotifyInput): Promise<NotifyResult> {
  const { notifications, users } = schemaFor(db);
  const link = safeNotificationLink(input.link);
  // Titles become email subjects: collapse line breaks/control characters so
  // a caller-supplied name can never break (or inject into) the mail header,
  // and never store an empty title.
  const title = input.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) || 'Notification';
  const body = (input.body ?? '').trim().slice(0, 2000);
  const result: NotifyResult = { created: 0, emailed: 0, skipped: 0 };
  for (const userId of [...new Set(input.userIds)]) {
    const user = await execGet(
      db.select({ id: users.id, email: users.email, status: users.status }).from(users).where(eq(users.id, userId)),
    ) as { id: string; email: string; status: string } | undefined;
    if (!user || user.status !== 'active') { result.skipped += 1; continue; }
    const pref = (await getPreferences(db, userId)).find((p) => p.category === input.category)!;
    if (!pref.inApp && pref.emailMode === 'off') { result.skipped += 1; continue; }
    const id = randomUUID();
    // Instant email with no mail server configured waits as a digest row
    // (like a digest preference) instead of being silently dropped: once
    // mail is configured the digest job delivers it, and switching the
    // category off meanwhile still stops it there.
    const emailState = pref.emailMode === 'digest'
      || (pref.emailMode === 'instant' && user.email && !isEmailConfigured())
      ? 'digest' : 'none';
    await execRun(db.insert(notifications).values({
      id, userId, category: input.category, title, body, link,
      emailState, readAt: pref.inApp ? null : new Date().toISOString(),
      createdAt: new Date().toISOString(),
    }));
    result.created += 1;
    if (pref.emailMode === 'instant' && user.email && isEmailConfigured()) {
      const base = getEnvConfig().SITE_URL.replace(/\/+$/, '');
      const mail = await sendMail({
        to: user.email,
        subject: title,
        text: [
          body || title,
          ...(link ? ['', `Open: ${base}${link}`] : []),
          '',
          `Stop these emails: ${await unsubscribeUrl(db, userId, input.category)}`,
        ].join('\n'),
      }).catch(() => ({ sent: false as const }));
      await execRun(
        db.update(notifications).set({ emailState: mail?.sent ? 'sent' : 'failed' }).where(eq(notifications.id, id)),
      );
      if (mail?.sent) result.emailed += 1;
    }
  }
  return result;
}

/** Everyone whose role carries a permission (e.g. backup failure → admins). */
export async function userIdsWithPermission(db: MayoDB, permission: string): Promise<string[]> {
  const { users, rolePermissions } = schemaFor(db);
  const rows = await execAll(
    db.select({ id: users.id }).from(users)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, users.roleId))
      .where(and(eq(rolePermissions.permissionId, permission), eq(users.status, 'active'))),
  ) as Array<{ id: string }>;
  return [...new Set(rows.map((r) => r.id))];
}

export interface NotificationRow {
  id: string;
  category: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export async function listNotifications(
  db: MayoDB,
  userId: string,
  options: { unreadOnly?: boolean; page?: number; perPage?: number } = {},
): Promise<{ items: NotificationRow[]; total: number; unread: number }> {
  const { notifications } = schemaFor(db);
  // Capped so an absurd ?page= cannot overflow the database offset.
  const page = Math.min(10_000, Math.max(1, Math.trunc(options.page ?? 1) || 1));
  const perPage = Math.min(100, Math.max(1, Math.trunc(options.perPage ?? 20) || 20));
  const mine = eq(notifications.userId, userId);
  const filter = options.unreadOnly ? and(mine, isNull(notifications.readAt)) : mine;
  const items = await execAll(
    db.select({
      id: notifications.id, category: notifications.category, title: notifications.title,
      body: notifications.body, link: notifications.link, readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    }).from(notifications).where(filter)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(perPage).offset((page - 1) * perPage),
  ) as NotificationRow[];
  const totalRow = await execGet(
    db.select({ total: sql<number>`count(*)` }).from(notifications).where(filter),
  ) as { total: number } | undefined;
  const unreadRow = await execGet(
    db.select({ total: sql<number>`count(*)` }).from(notifications)
      .where(and(mine, isNull(notifications.readAt))),
  ) as { total: number } | undefined;
  return { items, total: Number(totalRow?.total ?? 0), unread: Number(unreadRow?.total ?? 0) };
}

/** Marks one (or all, when id is null) of the person's notifications read. */
export async function markRead(db: MayoDB, userId: string, id: string | null): Promise<number> {
  const { notifications } = schemaFor(db);
  const now = new Date().toISOString();
  const filter = id
    ? and(eq(notifications.userId, userId), eq(notifications.id, id), isNull(notifications.readAt))
    : and(eq(notifications.userId, userId), isNull(notifications.readAt));
  const before = await execGet(
    db.select({ total: sql<number>`count(*)` }).from(notifications).where(filter),
  ) as { total: number } | undefined;
  const count = Number(before?.total ?? 0);
  if (count === 0) return 0;
  await execRun(db.update(notifications).set({ readAt: now }).where(filter));
  return count;
}

/**
 * Sends one digest email per person with waiting 'digest' rows and marks
 * them sent/failed. Safe to run repeatedly: sent rows are never re-sent.
 */
/** Digest subject signed with the white-label brand (task 170); Mayo only when unset. */
export function digestSubject(brand: string, count: number): string {
  // The brand is a stored setting and the subject is a mail header: collapse
  // line breaks/control characters (never header injection, never a send
  // that fails on the header check) and cap the length, character-safe.
  const cleaned = brand.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const name = [...cleaned].slice(0, 80).join('').trim() || 'Mayo';
  return `Your ${name} digest (${count} update${count === 1 ? '' : 's'})`;
}

/**
 * Plain-text digest entries. Titles are flattened to one line and every body
 * line is indented, so stored text can never forge another digest entry or
 * an unsubscribe line at the start of a line.
 */
export function digestLines(
  rows: Array<{ title: string; body: string; link: string | null }>,
  base: string,
): string[] {
  return rows.flatMap((r) => [
    `• ${r.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Notification'}`,
    ...(r.body ? r.body.split(/\r\n|\r|\n/).map((line) => `  ${line}`) : []),
    ...(r.link ? [`  ${base}${r.link}`] : []),
  ]);
}

/** One digest email never carries more than this many updates; the rest stay waiting for the next run. */
const DIGEST_MAX_PER_EMAIL = 50;
/** One digest run reads at most this many waiting rows (oldest first); the rest wait for the next run. */
const DIGEST_MAX_PER_RUN = 1000;

export async function sendNotificationDigests(db: MayoDB): Promise<{ people: number; sent: number; failed: number }> {
  const { notifications, users } = schemaFor(db);
  const waiting = await execAll(
    db.select({
      id: notifications.id, userId: notifications.userId, category: notifications.category,
      title: notifications.title, body: notifications.body, link: notifications.link,
    }).from(notifications).where(eq(notifications.emailState, 'digest'))
      .orderBy(notifications.createdAt, notifications.id)
      .limit(DIGEST_MAX_PER_RUN),
  ) as Array<{ id: string; userId: string; category: string; title: string; body: string; link: string | null }>;
  const byUser = new Map<string, typeof waiting>();
  for (const row of waiting) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
  // Without a mail server the digest stays waiting instead of being marked
  // failed and lost; configuring mail later still delivers it.
  if (!isEmailConfigured()) return { people: byUser.size, sent: 0, failed: 0 };
  const base = getEnvConfig().SITE_URL.replace(/\/+$/, '');
  const brand = await getBrandName(db);
  let sent = 0;
  let failed = 0;
  for (const [userId, allRows] of byUser) {
    const user = await execGet(
      db.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, userId)),
    ) as { email: string; status: string } | undefined;
    if (!user?.email || user.status !== 'active') {
      // Nobody can receive these: stop them waiting (and blocking the oldest
      // rows of every later run). The bell rows themselves stay untouched.
      for (const row of allRows) {
        await execRun(db.update(notifications).set({ emailState: 'none' }).where(eq(notifications.id, row.id)));
      }
      continue;
    }
    // A category switched to email-off after the row was queued is not emailed.
    const prefs = await getPreferences(db, userId);
    const rows = [];
    for (const row of allRows) {
      const pref = prefs.find((p) => p.category === row.category);
      if (pref && pref.emailMode === 'off') {
        await execRun(db.update(notifications).set({ emailState: 'none' }).where(eq(notifications.id, row.id)));
      } else rows.push(row);
    }
    if (rows.length === 0) continue;
    // A long outage must not turn into one enormous email: send the oldest
    // updates now and leave the rest in 'digest' for the next run.
    rows.splice(DIGEST_MAX_PER_EMAIL);
    const lines = digestLines(rows, base);
    const categories = [...new Set(rows.map((r) => r.category))].filter(isNotificationCategory);
    const unsubscribes = await Promise.all(categories.map(async (c) => `Stop ${c} emails: ${await unsubscribeUrl(db, userId, c)}`));
    const mail = await sendMail({
      to: user.email,
      subject: digestSubject(brand, rows.length),
      text: [...lines, '', ...unsubscribes].join('\n'),
    }).catch(() => ({ sent: false as const }));
    for (const row of rows) {
      await execRun(
        db.update(notifications).set({ emailState: mail?.sent ? 'sent' : 'failed' }).where(eq(notifications.id, row.id)),
      );
    }
    if (mail?.sent) sent += 1;
    else failed += 1;
  }
  return { people: byUser.size, sent, failed };
}
