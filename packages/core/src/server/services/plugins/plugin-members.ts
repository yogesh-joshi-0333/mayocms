/**
 * @module services/plugins/plugin-members.ts
 * @description Membership levels for plugins (R2 item 7): `ctx.members.grant / revoke` (permission
 * `members:grant`) and `ctx.members.has / list` (permission `members:read`).
 *
 * A level is a short name (`gold`, `course-101`) a plugin gives a user, optionally until a date.
 * Levels are shared: a Members plugin grants `gold`, a Courses plugin checks it. Only the plugin that
 * granted a level to a user can change or revoke it. Expired levels count as absent. Stored in
 * site_settings (`member_levels:<userId>`, never public).
 *
 * Content restricted by level (`ctx.members.restrict`): a members-only post can also require one of a
 * list of levels (`member_restrict:<postId>`). Signed-in users without any of them see it locked, like
 * visitors; users who can edit posts (`posts:update`) always see it.
 */

import { eq, inArray } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { can } from '../auth/policy.js';

export const LEVEL_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Levels one user may hold at once (all plugins together). */
export const MAX_LEVELS_PER_USER = 100;

export interface MemberLevel {
  level: string;
  /** Plugin that granted it. */
  plugin: string;
  grantedAt: string;
  /** ISO time, or null for no expiry. */
  expiresAt: string | null;
}

type Stored = Record<string, Omit<MemberLevel, 'level'>>;

const settingKey = (userId: string) => `member_levels:${userId}`;

function checkUserId(userId: unknown): string {
  if (typeof userId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(userId)) {
    throw new Error('members: "userId" is not a valid user id.');
  }
  return userId;
}

function checkLevel(level: unknown): string {
  if (typeof level !== 'string' || !LEVEL_NAME.test(level)) {
    throw new Error('members: level must be 1-64 characters: a-z, 0-9, "-" or "_".');
  }
  return level;
}

/** An ISO date (2027-01-31, read as UTC midnight) or date-time with Z/offset; null when not one. */
function parseIsoExpiry(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(raw);
  if (!m) return null;
  const [, y, mo, d, hh = '0', mm = '0', ss = '0'] = m;
  // Reject rolled-over calendar dates (2027-02-30) that Date.parse would move.
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (probe.getUTCFullYear() !== Number(y) || probe.getUTCMonth() !== Number(mo) - 1 || probe.getUTCDate() !== Number(d)) return null;
  if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 60) return null;
  const t = Date.parse(m[4] === undefined ? `${raw}T00:00:00.000Z` : raw);
  return Number.isFinite(t) ? t : null;
}

async function readStored(userId: string): Promise<Stored> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const row = await execGet<{ value: string }>(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, settingKey(userId))));
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    // Keep only well-formed entries: a damaged record must not crash listing
    // or hand a plugin a level with a made-up owner/expiry.
    const out: Stored = {};
    for (const [level, e] of Object.entries(parsed as Record<string, unknown>)) {
      if (!LEVEL_NAME.test(level) || !e || typeof e !== 'object' || Array.isArray(e)) continue;
      const entry = e as Partial<MemberLevel>;
      if (typeof entry.plugin !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.plugin)) continue;
      if (typeof entry.grantedAt !== 'string' || !Number.isFinite(Date.parse(entry.grantedAt))) continue;
      if (entry.expiresAt !== null && (typeof entry.expiresAt !== 'string' || !Number.isFinite(Date.parse(entry.expiresAt)))) continue;
      out[level] = { plugin: entry.plugin, grantedAt: entry.grantedAt, expiresAt: entry.expiresAt };
    }
    return out;
  } catch {
    return {};
  }
}

async function writeStored(userId: string, stored: Stored): Promise<void> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const key = settingKey(userId);
  if (Object.keys(stored).length === 0) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
    return;
  }
  const value = JSON.stringify(stored);
  const nowIso = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: nowIso }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } })
  );
}

const isLive = (e: { expiresAt: string | null }, now: number) => e.expiresAt === null || Date.parse(e.expiresAt) > now;

/** Gives `level` to a user (or changes its expiry). `expiresAt`: ISO date/time in the future, or null/undefined for none. */
export async function grantLevel(plugin: string, userId: unknown, level: unknown, options?: unknown): Promise<MemberLevel> {
  const id = checkUserId(userId);
  const name = checkLevel(level);
  if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) {
    throw new Error('members.grant: "options" must be an object such as { expiresAt: "2027-01-31T00:00:00Z" }.');
  }
  const unknownKeys = options ? Object.keys(options).filter((k) => k !== 'expiresAt') : [];
  if (unknownKeys.length > 0) {
    throw new Error(`members.grant: unknown option "${unknownKeys[0]}" (only "expiresAt" is supported).`);
  }
  const rawExpiry = options ? (options as { expiresAt?: unknown }).expiresAt : undefined;
  let expiresAt: string | null = null;
  if (rawExpiry !== undefined && rawExpiry !== null) {
    const t = parseIsoExpiry(rawExpiry);
    if (t === null) throw new Error('members.grant: "expiresAt" must be an ISO date/time such as "2027-01-31T00:00:00Z".');
    if (t <= Date.now()) throw new Error('members.grant: "expiresAt" must be in the future.');
    expiresAt = new Date(t).toISOString();
  }
  const { db } = getDatabase();
  const { users } = schemaFor(db);
  if (!(await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, id))))) {
    throw new Error(`members.grant: no user "${id}".`);
  }
  const stored = await readStored(id);
  const now = Date.now();
  const current = stored[name];
  if (current && current.plugin !== plugin && isLive(current, now)) {
    throw new Error(`members.grant: level "${name}" of this user was granted by plugin "${current.plugin}".`);
  }
  // Drop expired entries while we are here.
  for (const [k, e] of Object.entries(stored)) if (!isLive(e, now)) delete stored[k];
  if (!stored[name] && Object.keys(stored).length >= MAX_LEVELS_PER_USER) {
    throw new Error(`members.grant: a user can hold at most ${MAX_LEVELS_PER_USER} levels.`);
  }
  const entry = { plugin, grantedAt: new Date(now).toISOString(), expiresAt };
  stored[name] = entry;
  await writeStored(id, stored);
  return { level: name, ...entry };
}

/** Takes away a level this plugin granted. False when the user does not hold it from this plugin. */
export async function revokeLevel(plugin: string, userId: unknown, level: unknown): Promise<boolean> {
  const id = checkUserId(userId);
  const name = checkLevel(level);
  const stored = await readStored(id);
  if (stored[name]?.plugin !== plugin) return false;
  delete stored[name];
  await writeStored(id, stored);
  return true;
}

/** The user's live (not expired) levels, from any plugin. */
export async function listLevels(userId: unknown): Promise<MemberLevel[]> {
  const id = checkUserId(userId);
  const now = Date.now();
  return Object.entries(await readStored(id))
    .filter(([, e]) => isLive(e, now))
    .map(([level, e]) => ({ level, plugin: e.plugin, grantedAt: e.grantedAt, expiresAt: e.expiresAt }))
    .sort((a, b) => a.level.localeCompare(b.level));
}

export async function hasLevel(userId: unknown, level: unknown): Promise<boolean> {
  const name = checkLevel(level);
  return (await listLevels(userId)).some((l) => l.level === name);
}

/** When a user is deleted: forget their levels. */
export async function deleteMemberLevels(userId: string): Promise<void> {
  await writeStored(checkUserId(userId), {});
}

/** Levels one post may list. */
export const MAX_LEVELS_PER_POST = 20;

const restrictKey = (postId: string) => `member_restrict:${postId}`;

interface Restriction {
  plugin: string;
  levels: string[];
}

function parseRestriction(value: string): Restriction {
  try {
    const r = JSON.parse(value) as Partial<Restriction>;
    const plugin = typeof r?.plugin === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(r.plugin) ? r.plugin : '';
    const levels = Array.isArray(r?.levels)
      ? [...new Set(r.levels.filter((l): l is string => typeof l === 'string' && LEVEL_NAME.test(l)))].slice(0, MAX_LEVELS_PER_POST)
      : [];
    // A restriction row exists but cannot be read: fail closed (no level opens
    // the post, no plugin may overwrite it) instead of unlocking members' content.
    return { plugin, levels };
  } catch {
    return { plugin: '', levels: [] };
  }
}

/** The levels a post needs (any one of them), or null when it needs none. */
export async function postRestriction(postId: unknown): Promise<Restriction | null> {
  if (typeof postId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(postId)) {
    throw new Error('members.restrict: "postId" is not a valid post id.');
  }
  const id = postId;
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const row = await execGet<{ value: string }>(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, restrictKey(id))));
  return row ? parseRestriction(row.value) : null;
}

/**
 * Makes a post need one of `levels` (an empty list removes the restriction). Only applies while the
 * post's visibility is "members". Refused when another plugin restricted the post.
 */
export async function restrictPost(plugin: string, postId: unknown, levels: unknown): Promise<string[]> {
  if (typeof postId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(postId)) {
    throw new Error('members.restrict: "postId" is not a valid post id.');
  }
  const id = postId;
  if (!Array.isArray(levels)) throw new Error('members.restrict: "levels" must be an array of level names.');
  if (levels.length > MAX_LEVELS_PER_POST * 5) throw new Error(`members.restrict: at most ${MAX_LEVELS_PER_POST} levels per post.`);
  const names = [...new Set(levels.map(checkLevel))];
  if (names.length > MAX_LEVELS_PER_POST) throw new Error(`members.restrict: at most ${MAX_LEVELS_PER_POST} levels per post.`);
  const { db } = getDatabase();
  const { siteSettings, posts } = schemaFor(db);
  if (!(await execGet(db.select({ id: posts.id }).from(posts).where(eq(posts.id, id))))) {
    throw new Error(`members.restrict: no post "${id}".`);
  }
  const current = await postRestriction(id);
  if (current && current.plugin !== plugin) {
    throw new Error(`members.restrict: post "${id}" is restricted by plugin "${current.plugin}".`);
  }
  const key = restrictKey(id);
  if (names.length === 0) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
    return [];
  }
  const value = JSON.stringify({ plugin, levels: names });
  const nowIso = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: nowIso }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } })
  );
  return names;
}

/**
 * Of these members-only posts, the ones `user` may not read because they need a level the user lacks.
 * Anonymous viewers (user null) are locked out of every restricted post. Editors and above read everything; being
 * allowed to write posts (author, contributor) is not a membership. Prefer `lockedPostIds` (content/post-access.ts).
 */
export async function levelLockedPostIds(
  postIds: string[],
  user: { id?: string; roleId?: string; permissions?: string[] } | null
): Promise<Set<string>> {
  const locked = new Set<string>();
  const ids = [...new Set(postIds)].filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id));
  if (ids.length === 0 || (user && can({ roleId: user.roleId ?? '', permissions: user.permissions ?? [] }, 'posts:edit-others'))) return locked;
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const rows: Array<{ key: string; value: string }> = [];
  for (let i = 0; i < ids.length; i += 200) {
    rows.push(
      ...(await execAll<{ key: string; value: string }>(
        db
          .select({ key: siteSettings.key, value: siteSettings.value })
          .from(siteSettings)
          .where(inArray(siteSettings.key, ids.slice(i, i + 200).map(restrictKey)))
      ))
    );
  }
  if (rows.length === 0) return locked;
  const held = new Set(user?.id ? (await listLevels(user.id)).map((l) => l.level) : []);
  for (const row of rows) {
    const r = parseRestriction(row.value);
    if (!r.levels.some((l) => held.has(l))) locked.add(row.key.slice('member_restrict:'.length));
  }
  return locked;
}
