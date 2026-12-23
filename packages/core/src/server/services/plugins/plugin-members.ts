/**
 * @module services/plugins/plugin-members.ts
 * @description Membership levels for plugins (R2 item 7): `ctx.members.grant / revoke` (permission
 * `members:grant`) and `ctx.members.has / list` (permission `members:read`).
 *
 * A level is a short name (`gold`, `course-101`) a plugin gives a user, optionally until a date.
 * Levels are shared: a Members plugin grants `gold`, a Courses plugin checks it. Only the plugin that
 * granted a level to a user can change or revoke it. Expired levels count as absent. Stored in
 * site_settings (`member_levels:<userId>`, never public).
 */

import { eq } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';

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
  const id = String(userId ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('members: "userId" is not a valid user id.');
  return id;
}

function checkLevel(level: unknown): string {
  const name = String(level ?? '');
  if (!LEVEL_NAME.test(name)) throw new Error('members: level must be 1-64 characters: a-z, 0-9, "-" or "_".');
  return name;
}

async function readStored(userId: string): Promise<Stored> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const row = await execGet<{ value: string }>(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, settingKey(userId))));
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Stored) : {};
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
  const rawExpiry = options && typeof options === 'object' ? (options as { expiresAt?: unknown }).expiresAt : undefined;
  let expiresAt: string | null = null;
  if (rawExpiry !== undefined && rawExpiry !== null) {
    const t = typeof rawExpiry === 'string' ? Date.parse(rawExpiry) : NaN;
    if (!Number.isFinite(t)) throw new Error('members.grant: "expiresAt" must be an ISO date/time.');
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
