/**
 * @module services/system/first-steps.ts
 * @description Dashboard "first steps" card (P4). Each step is worked out from real data; sample content made by the
 * installer never counts as the owner's own. Dismissing is remembered per user in site_settings.
 */
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { menus, posts, siteSettings } from '../../db/schema.js';

/** Ids the installer creates (seeder.ts); these never count as the owner's own work. */
export const SAMPLE_POST_IDS = ['post-hello-world', 'page-about', 'page-contact'];
const SEED_MENU_ITEM_PREFIX = 'nav-';
export const EMAIL_TESTED_KEY = 'onboarding_email_tested';

export interface FirstStep {
  id: 'site-name' | 'logo' | 'theme' | 'menu' | 'first-page' | 'test-email' | 'backup';
  label: string;
  done: boolean;
  /** Admin path that does the step. */
  href: string;
  /** Permission needed to do the step. */
  permission: string;
}

export interface FirstStepsFacts {
  siteTitle: string;
  logoUrl: string;
  activeTheme: string | null;
  menuItemIds: string[];
  ownContentCount: number;
  emailTested: boolean;
  hasBackup: boolean;
}

export function evaluateFirstSteps(f: FirstStepsFacts): FirstStep[] {
  return [
    { id: 'site-name', label: 'Name your site', done: f.siteTitle.trim() !== '' && f.siteTitle.trim() !== 'My Mayo Site', href: '/admin/settings', permission: 'settings:manage' },
    { id: 'logo', label: 'Add your logo', done: f.logoUrl.trim() !== '', href: '/admin/settings', permission: 'settings:manage' },
    { id: 'theme', label: 'Choose a theme', done: Boolean(f.activeTheme) && f.activeTheme !== 'default', href: '/admin/themes', permission: 'settings:manage' },
    { id: 'menu', label: 'Set up your menu', done: f.menuItemIds.some((id) => !id.startsWith(SEED_MENU_ITEM_PREFIX)), href: '/admin/menus', permission: 'settings:manage' },
    { id: 'first-page', label: 'Publish your first page', done: f.ownContentCount > 0, href: '/admin/content/page', permission: 'posts:create' },
    { id: 'test-email', label: 'Send a test email', done: f.emailTested, href: '/admin/settings', permission: 'settings:manage' },
    { id: 'backup', label: 'Make a backup', done: f.hasBackup, href: '/admin/tools?tab=backups', permission: 'settings:manage' },
  ];
}

const dismissKey = (userId: string) => `onboarding_dismissed:${userId}`;

export async function setSetting(db: MayoDB, key: string, value: string): Promise<void> {
  const updatedAt = new Date().toISOString();
  await execRun(db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt }).onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } }));
}

export async function markEmailTested(db: MayoDB): Promise<void> {
  await setSetting(db, EMAIL_TESTED_KEY, new Date().toISOString());
}

export async function dismissFirstSteps(db: MayoDB, userId: string): Promise<void> {
  await setSetting(db, dismissKey(userId), '1');
}

export async function loadFirstSteps(
  db: MayoDB,
  opts: { userId: string; permissions: readonly string[]; isSuperAdmin: boolean; hasBackup: boolean }
): Promise<{ steps: FirstStep[]; dismissed: boolean; visible: boolean }> {
  const settingKeys = ['site_title', 'logo_url', 'active_theme', EMAIL_TESTED_KEY, dismissKey(opts.userId)];
  const rows = await execAll(db.select().from(siteSettings).where(inArray(siteSettings.key, settingKeys)));
  const s = new Map(rows.map((r) => [r.key, r.value]));
  const menuRows = await execAll(db.select({ itemsJson: menus.itemsJson }).from(menus));
  const menuItemIds: string[] = [];
  for (const m of menuRows) {
    try {
      for (const it of JSON.parse(m.itemsJson) as Array<{ id?: unknown }>) if (typeof it.id === 'string') menuItemIds.push(it.id);
    } catch {
      // A broken menu counts as no items.
    }
  }
  const own = await execGet(
    db.select({ id: posts.id }).from(posts).where(and(inArray(posts.postTypeSlug, ['page', 'post']), eq(posts.status, 'published'), notInArray(posts.id, SAMPLE_POST_IDS)))
  );
  const all = evaluateFirstSteps({
    siteTitle: s.get('site_title') ?? '',
    logoUrl: s.get('logo_url') ?? '',
    activeTheme: s.get('active_theme') ?? null,
    menuItemIds,
    ownContentCount: own ? 1 : 0,
    emailTested: Boolean(s.get(EMAIL_TESTED_KEY)),
    hasBackup: opts.hasBackup,
  });
  const steps = all.filter((st) => opts.isSuperAdmin || opts.permissions.includes(st.permission));
  const dismissed = s.get(dismissKey(opts.userId)) === '1';
  return { steps, dismissed, visible: !dismissed && steps.some((st) => !st.done) };
}
