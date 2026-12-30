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

export const UpdateSettingsSchema = z.object({
  siteTitle: z.string().trim().min(1, 'Site title is required').max(100),
  siteTagline: z.string().trim().max(200).optional().default(''),
  brandName: z.string().trim().min(1, 'Brand name is required').max(100),
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Primary color must be a valid hex color (e.g. #3b82f6)'),
  logoUrl: z.string().trim().max(500).refine(isValidLogoUrl, LOGO_URL_MESSAGE).optional().default(''),
  faviconUrl: z.string().trim().max(500).optional().default(''),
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
  /** Task 128: may AI crawlers read the public site (robots.txt rules)? */
  aiCrawlersAllowed: z.boolean().optional(),
  /** Task 127: delete form submissions after this many days (0 = keep forever). */
  formSubmissionRetentionDays: z.coerce.number().int().min(0).max(3650).optional(),
  /** Days trashed content is kept before the daily purge deletes it for good: 7, 30 (default), 90, or 0 = keep forever. */
  trashRetentionDays: z.coerce.number().int().refine((v) => [0, 7, 30, 90].includes(v), 'Trash retention must be 0 (never), 7, 30 or 90 days.').optional(),
  /** Embeds load only after a visitor clicks (default on); a post/page can override it. */
  embedsClickToLoad: z.boolean().optional(),
  /** Turn a webhook off after this many exhausted deliveries in a row: 5, 10 (default), 20, or 0 = never. */
  webhookAutoDisableAfter: z.coerce.number().int().refine((v) => [0, 5, 10, 20].includes(v), 'Webhook auto-disable must be 0 (never), 5, 10 or 20.').optional(),
  /** Monthly AI assistant token cap; 0 (default) = no cap. Warn at 80%, stop at 100%. */
  aiMonthlyBudgetTokens: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  /** When on, the editor blocks publishing while an image has no description and is not decorative. Off by default: a warning only. */
  requireAltText: z.boolean().optional(),
  timezone: z
    .string()
    .trim()
    .max(60)
    .refine((tz) => isValidTimeZone(tz), { message: 'Unknown time zone. Use a name like UTC, Europe/Berlin or Asia/Kolkata.' })
    .optional(),
  dateFormat: z.string().trim().max(40).optional(),
});
