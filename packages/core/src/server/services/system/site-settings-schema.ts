/**
 * @module services/system/site-settings-schema.ts
 * @description The one validation schema for site settings, shared by
 * PUT/PATCH /api/v1/settings and by settings import, so an imported file
 * can never store a value the settings form would refuse.
 */

import { z } from 'zod';
import { FONT_FAMILY_KEYS } from '../../../shared/fonts.js';
import { isValidTimeZone } from '../../../shared/site-date.js';
import { isValidLogoUrl, LOGO_URL_MESSAGE } from '../../../shared/logo-url.js';
import { AI_CRAWLERS } from '../../../shared/seo.js';
import { hiddenAdminMenusAreValid, HIDEABLE_ADMIN_MENUS } from '../../../shared/white-label.js';

export const UpdateSettingsSchema = z.object({
  siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
  siteTagline: z.string().trim().max(200).optional().default(''),
  brandName: z.string().trim().min(1, 'Brand name is required').max(100),
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Primary color must be a valid hex color (e.g. #3b82f6)'),
  logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE).optional().default(''),
  faviconUrl: z.string().trim().max(500).refine(isValidLogoUrl, 'The favicon address must be a picture from Media or a full web address starting with https://').optional().default(''),
  footerText: z.string().trim().max(300, 'Footer text must be 300 characters or less').optional().default(''),
  /** Help links in the admin: empty = Mayo docs, "off" = hidden, or an https address of your own docs. */
  helpUrl: z.string().trim().max(300).refine((v) => v === '' || v.toLowerCase() === 'off' || /^https:\/\/\S+$/i.test(v), 'Use https://… , "off" or leave empty').optional().default(''),
  fontFamily: z.enum(FONT_FAMILY_KEYS).optional(),
  /** Colour of the admin's primary buttons; separate from the public site's primaryColor. */
  adminColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}(,#[0-9a-fA-F]{6})?$/, 'Admin color must be a hex color or two joined by a comma (e.g. #6d28d9,#0e7490)')
    .optional(),
  postsPerPage: z.coerce.number().int().min(1).max(100).optional(),
  blogPublic: z.boolean().optional(),
  registrationOpen: z.boolean().optional(),
  commentsEnabled: z.boolean().optional(),
  commentModeration: z.boolean().optional(),
  revisionsPerPost: z.coerce.number().int().min(0).max(500).optional(),
  /** Media library size limit in MB; 0 (default) = no limit. Uploads over it are refused (task 64). */
  mediaQuotaMb: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /** Task 128: may AI crawlers read the public site (robots.txt rules)? */
  aiCrawlersAllowed: z.boolean().optional(),
  /** Task 127: delete form submissions after this many days (0 = keep forever). */
  formSubmissionRetentionDays: z.coerce.number().int().min(0).max(3650).optional(),
  /** Task 128: AI crawlers blocked one by one in robots.txt (master switch above blocks all). */
  aiCrawlersBlocked: z.array(z.enum(AI_CRAWLERS as unknown as [string, ...string[]])).max(AI_CRAWLERS.length).optional(),
  /** Task 120/127: clear comment IP addresses after this many days (0 = keep forever). */
  commentIpRetentionDays: z.coerce.number().int().min(0).max(3650).optional(),
  /** Task 120/127: delete spam/trash comments after this many days (0 = keep forever). */
  commentSpamRetentionDays: z.coerce.number().int().min(0).max(3650).optional(),
  /** Days trashed content is kept before the daily purge deletes it for good: 7, 30 (default), 90, or 0 = keep forever. */
  trashRetentionDays: z.coerce.number().int().refine((v) => [0, 7, 30, 90].includes(v), 'Trash retention must be 0 (never), 7, 30 or 90 days.').optional(),
  /** Embeds load only after a visitor clicks (default on); a post/page can override it. */
  embedsClickToLoad: z.boolean().optional(),
  /** Turn a webhook off after this many exhausted deliveries in a row: 5, 10 (default), 20, or 0 = never. */
  webhookAutoDisableAfter: z.coerce.number().int().refine((v) => [0, 5, 10, 20].includes(v), 'Webhook auto-disable must be 0 (never), 5, 10 or 20.').optional(),
  /** Monthly AI assistant token cap; 0 (default) = no cap. Warn at 80%, stop at 100%. */
  aiMonthlyBudgetTokens: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  /** Background jobs the worker runs at once: 1 (default), 2, 3, 4, 6 or 8. */
  jobWorkerConcurrency: z.coerce.number().int().refine((v) => [1, 2, 3, 4, 6, 8].includes(v), 'Jobs at once must be 1, 2, 3, 4, 6 or 8.').optional(),
  /** Minutes a job may stay "running" before it counts as cut off: 5, 15 (default), 30 or 60. */
  jobStaleMinutes: z.coerce.number().int().refine((v) => [5, 15, 30, 60].includes(v), 'Stuck-job minutes must be 5, 15, 30 or 60.').optional(),
  /** Tries a new background job gets when its caller does not say: 1, 3 (default), 5 or 10. */
  jobDefaultMaxAttempts: z.coerce.number().int().refine((v) => [1, 3, 5, 10].includes(v), 'Job tries must be 1, 3, 5 or 10.').optional(),
  /** Longest wait between job tries, in seconds: 30, 60 (default), 300 or 900. */
  jobRetryBackoffCapSeconds: z.coerce.number().int().refine((v) => [30, 60, 300, 900].includes(v), 'Job retry wait cap must be 30, 60, 300 or 900 seconds.').optional(),
  /** Hours between "job gave up" mails for one job type: 1 (default), 6, 24, or 0 = never mail. */
  jobDeadNoticeHours: z.coerce.number().int().refine((v) => [0, 1, 6, 24].includes(v), 'Job gave-up mail interval must be 0 (never), 1, 6 or 24 hours.').optional(),
  /** Settings import/reset/revert history entries kept: 5, 20 (default), 50 or 100. */
  settingsHistoryKeep: z.coerce.number().int().refine((v) => [5, 20, 50, 100].includes(v), 'Settings history kept must be 5, 20, 50 or 100 entries.').optional(),
  /** When on, the editor blocks publishing while an image has no description and is not decorative. Off by default: a warning only. */
  requireAltText: z.boolean().optional(),
  /** Post type slugs left out of sitemap.xml, comma-separated; empty lists every public type. */
  sitemapExcludedPostTypes: z.string().trim().max(500).regex(/^([a-z0-9][a-z0-9_-]*(\s*,\s*[a-z0-9][a-z0-9_-]*)*)?$/, 'Use comma-separated post type slugs, for example product, event.').optional(),
  /** Warn on the jobs card when the oldest waiting job is older than this; 0 = no warning. */
  jobsOldestPendingAlertMinutes: z.coerce.number().int().min(0).max(10080).optional(),
  /** Shared-cache lifetime for public pages in seconds (task 121); 0 = do not share-cache. */
  publicCacheSMaxAge: z.coerce.number().int().min(0).max(86_400).optional(),
  /** Pages kept in the public page cache: 0 turns it off, otherwise 10 to 5000 (default 200). */
  pageCacheMaxEntries: z.coerce.number().int().refine((v) => v === 0 || (v >= 10 && v <= 5000), 'Page cache size must be 0 (off) or 10 to 5000 pages.').optional(),
  /** Minutes a cached page may be served before rendering again: 1 to 1440 (default 10). */
  pageCacheTtlMinutes: z.coerce.number().int().min(1).max(1440).optional(),
  /** Hours between scheduled backups: 6, 12, 24 (default), 72, 168, or 0 = off. */
  backupIntervalHours: z.coerce.number().int().refine((v) => [0, 6, 12, 24, 72, 168].includes(v), 'Scheduled backups must be every 6, 12, 24, 72 or 168 hours, or 0 to turn them off.').optional(),
  /** Backups kept when a new one is made: 3 to 100 (default 10). */
  backupRetentionCount: z.coerce.number().int().min(3).max(100).optional(),
  /** Days finished background jobs are kept as history: 0 (forever), 7 (default), 30, 90 or 180. */
  jobHistoryRetentionDays: z.coerce.number().int().refine((v) => [0, 7, 30, 90, 180].includes(v), 'Job history must be 0 (forever), 7, 30, 90 or 180 days.').optional(),
  /** Site Health warns when the newest backup is older than this: 0 (never), 1, 3, 7 (default), 14 or 30 days. */
  backupAgeAlertDays: z.coerce.number().int().refine((v) => [0, 1, 3, 7, 14, 30].includes(v), 'Backup age warning must be 0 (never), 1, 3, 7, 14 or 30 days.').optional(),
  /** Category a new post gets when none is chosen; empty = the seeded Uncategorized category. */
  defaultCategoryId: z.string().trim().max(100).optional(),
  timezone: z
    .string()
    .trim()
    .max(60)
    .refine((tz) => isValidTimeZone(tz), { message: 'Unknown time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata.' })
    .optional(),
  dateFormat: z.string().trim().max(40).optional(),
  /** White-label: admin menu ids to hide, comma separated (dashboard/settings/account never hide). */
  hiddenAdminMenus: z.string().trim().max(500)
    .refine(hiddenAdminMenusAreValid, `Use menu names from: ${HIDEABLE_ADMIN_MENUS.join(', ')}.`)
    .optional().default(''),
  /** Client limits: role ids that may change words/pictures but not page layout, comma separated. */
  layoutLockedRoles: z.string().trim().max(500)
    .refine((v) => v.split(',').every((p) => p.trim() === '' || (/^[a-z0-9_-]{1,64}$/i.test(p.trim()) && p.trim().toLowerCase() !== 'super-admin')),
      'Use role names separated by commas. The super-admin cannot be layout-locked.')
    .optional().default(''),
  /** Audit entries kept for this many days: 0 (forever), 30, 90, 180, 365 (default) or 730. AUDIT_RETENTION_DAYS in the environment wins over this. */
  auditRetentionDays: z.coerce.number().int().refine((v) => [0, 30, 90, 180, 365, 730].includes(v), 'Audit retention must be 0 (never), 30, 90, 180, 365 or 730 days.').optional(),
});
