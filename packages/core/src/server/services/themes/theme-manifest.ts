/**
 * @module services/themes/theme-manifest.ts
 * @description The `theme.json` contract (manifest v2, tasks 107/108). Light on purpose:
 * the CLI validates a theme folder without loading the server or database.
 * Two readers: `validateThemeManifest` is strict and gates install/upload, packing and
 * editing `theme.json`; `parseInstalledThemeManifest` is lenient and reads themes already
 * on disk, so a theme installed before v2 (version "1.0", more than 10 tags, a screenshot
 * that is not a theme-relative image path) stays listed, active and served.
 */

import { plainIssueMessage } from '../../http/validation-message.js';
import { z } from 'zod';
import { isMayoRange } from '../shared/mayo-range.js';

const slug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'must be lowercase letters, numbers and hyphens, starting and ending with a letter or number')
  .max(60);
const label = z.string().max(80).refine((v) => v.trim().length > 0, 'must not be blank');
/** A theme-relative path (entry/assetsDir): no scheme, drive, backslash, leading slash or `..`/`.`/empty segment. */
const relativePath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/, 'must be a theme-relative path')
  .refine((v) => v.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'), 'must stay inside the theme folder');
const range = z.string().max(60).refine(isMayoRange, 'must be a version range such as ">=1.0.0"');
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
/** A theme-relative image path: no scheme, no leading slash or drive, no `..` segment. */
const screenshot = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+\.(png|jpe?g|webp|gif|avif)$/i, 'must be a theme-relative image path such as "screenshot.png"')
  .refine((p) => p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'), 'must stay inside the theme folder');

export const THEME_SETTING_TYPES = ['text', 'textarea', 'number', 'boolean', 'color', 'select', 'image', 'url'] as const;

const uniqueBy = <T>(items: T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;

const ThemeSettingSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/, 'setting key must be snake_case').max(60),
    label,
    type: z.enum(THEME_SETTING_TYPES),
    group: z.string().max(60).refine((v) => v.trim().length > 0, 'must not be blank').optional(),
    options: z
      .array(z.string().min(1).max(60))
      .min(1)
      .max(50)
      .refine((o) => uniqueBy(o, (x) => x), 'options must be unique')
      .optional(),
    default: z.union([z.string().max(500), z.number().finite(), z.boolean()]).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.type === 'select' && !s.options?.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'a select setting needs options' });
    }
    if (s.default === undefined) return;
    const bad = (want: string) =>
      ctx.addIssue({ code: 'custom', path: ['default'], message: `default for a ${s.type} setting must be ${want}` });
    if (s.type === 'boolean' && typeof s.default !== 'boolean') bad('true or false');
    else if (s.type === 'number' && typeof s.default !== 'number') bad('a number');
    else if (s.type === 'color' && !(typeof s.default === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.default))) bad('a hex colour such as #112233');
    else if (s.type === 'select' && !(typeof s.default === 'string' && s.options?.includes(s.default))) bad('one of its options');
    else if (!['boolean', 'number', 'color', 'select'].includes(s.type) && typeof s.default !== 'string') bad('text');
  });

export const ThemeManifestSchema = z
  .object({
    slug,
    name: label,
    version: z.string().max(30).regex(SEMVER, 'version must be semver such as "1.0.0"'),
    /** Which Mayo versions this works on, e.g. ">=0.1.0 <2". Checked on install and activation. */
    mayo: range.optional(),
    /** Plugins this theme looks best with. Only shown as a hint; never installed by itself. */
    recommends: z.array(z.object({ slug, version: range.optional() })).max(10).refine((r) => uniqueBy(r, (x) => x.slug), 'recommended plugins must be unique').optional(),
    description: z.string().max(1000).optional().default(''),
    author: z.string().max(80).optional().default('Community'),
    type: z.enum(['builtin', 'astro', 'astro-ssr', 'template']).default('template'),
    entry: relativePath.optional().default('server/entry.mjs'),
    assetsDir: relativePath.optional().default('assets'),
    // --- manifest v2 (all optional) ---
    license: z.string().min(1).max(60).optional(),
    tags: z.array(z.string().min(1).max(30)).max(10).refine((t) => uniqueBy(t, (x) => x), 'tags must be unique').optional(),
    /** Slug of the parent theme this one inherits templates from (declared; inheritance itself is task 109/110). */
    parent: slug.optional(),
    requires: z
      .object({
        mayo: range.optional(),
        plugins: z.array(z.object({ slug, version: range.optional() })).max(20).refine((r) => uniqueBy(r, (x) => x.slug), 'required plugins must be unique').optional(),
      })
      .optional(),
    supports: z.array(z.string().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'support tokens are lowercase words with hyphens').max(40)).max(30).refine((t) => uniqueBy(t, (x) => x), 'supports must be unique').optional(),
    screenshots: z.array(screenshot).max(10).optional(),
    settings: z.array(ThemeSettingSchema).max(100).optional(),
    regions: z.array(z.object({ id: slug, label })).max(30).optional(),
    templates: z
      .array(z.object({ slug, name: label, for: z.enum(['post', 'page', 'any']).optional() }))
      .max(50)
      .optional(),
  })
  .superRefine((m, ctx) => {
    if (m.parent === m.slug) ctx.addIssue({ code: 'custom', path: ['parent'], message: 'a theme cannot be its own parent' });
    if (m.settings && !uniqueBy(m.settings, (s) => s.key)) {
      ctx.addIssue({ code: 'custom', path: ['settings'], message: 'setting keys must be unique' });
    }
    if (m.regions && !uniqueBy(m.regions, (r) => r.id)) {
      ctx.addIssue({ code: 'custom', path: ['regions'], message: 'region ids must be unique' });
    }
    if (m.templates && !uniqueBy(m.templates, (t) => t.slug)) {
      ctx.addIssue({ code: 'custom', path: ['templates'], message: 'template slugs must be unique' });
    }
  });

export type ThemeManifest = z.infer<typeof ThemeManifestSchema>;

/**
 * Reading a theme that is already installed. The bounds v2 tightened keep their pre-v2
 * values (any short version string, 20 tags of 40, screenshots as declared, an empty
 * license, a slug with no length cap), and an optional field that does not fit v2 is
 * dropped instead of taking the whole theme out of the listing — with it, its active
 * status. Only a manifest without a usable slug, name or version is unreadable.
 * Never use this to accept a package: install/upload stays on the strict schema above.
 */
export const InstalledThemeManifestSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(30),
  mayo: ThemeManifestSchema.shape.mayo.catch(undefined),
  recommends: ThemeManifestSchema.shape.recommends.catch(undefined),
  description: z.string().max(1000).catch('').default(''),
  author: z.string().max(80).catch('Community').default('Community'),
  type: z.enum(['builtin', 'astro', 'astro-ssr', 'template']).catch('template').default('template'),
  entry: relativePath.catch('server/entry.mjs').default('server/entry.mjs'),
  assetsDir: relativePath.catch('assets').default('assets'),
  license: z.string().max(60).optional().catch(undefined),
  tags: z.array(z.string().min(1).max(40)).max(20).optional().catch(undefined),
  parent: ThemeManifestSchema.shape.parent.catch(undefined),
  requires: ThemeManifestSchema.shape.requires.catch(undefined),
  supports: ThemeManifestSchema.shape.supports.catch(undefined),
  screenshots: z.array(z.string().min(1).max(200)).max(10).optional().catch(undefined),
  settings: z
    .array(ThemeSettingSchema)
    .max(100)
    .refine((s) => uniqueBy(s, (x) => x.key))
    .optional()
    .catch(undefined),
  regions: z
    .array(z.object({ id: slug, label: z.string().min(1).max(80) }))
    .max(30)
    .refine((r) => uniqueBy(r, (x) => x.id))
    .optional()
    .catch(undefined),
  templates: z
    .array(z.object({ slug, name: z.string().min(1).max(80), for: z.enum(['post', 'page', 'any']).optional() }))
    .max(50)
    .refine((t) => uniqueBy(t, (x) => x.slug))
    .optional()
    .catch(undefined),
});

/** The manifest of an installed theme, or null when it has no usable slug, name or version. */
export function parseInstalledThemeManifest(raw: unknown): ThemeManifest | null {
  const parsed = InstalledThemeManifestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const manifest: ThemeManifest = parsed.data;
  if (manifest.parent === manifest.slug) delete manifest.parent;
  return manifest;
}

export interface ThemeManifestReport {
  manifest: ThemeManifest | null;
  errors: string[];
  /** Unknown top-level keys: kept out of the parsed manifest, named here so authors spot typos. */
  warnings: string[];
}

/** Parse a raw `theme.json` value; unknown keys warn instead of failing (older Mayo must not refuse newer themes). */
export function validateThemeManifest(raw: unknown): ThemeManifestReport {
  const warnings: string[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const known = new Set(Object.keys(ThemeManifestSchema.shape));
    for (const key of Object.keys(raw).slice(0, 100)) {
      if (!known.has(key)) {
        const shown = [...key.replace(/[\u0000-\u001F\u007F]/g, '?')].slice(0, 60).join('');
        warnings.push(`unknown field "${shown}" in theme.json (ignored)`);
      }
    }
  }
  const parsed = ThemeManifestSchema.safeParse(raw);
  if (parsed.success) return { manifest: parsed.data, errors: [], warnings };
  return {
    manifest: null,
    errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'theme.json'}: ${plainIssueMessage(i, 'the value').replace(/\.$/, '')}`),
    warnings,
  };
}

/**
 * The published JSON Schema for `theme.json`. `docs/themes/theme.schema.json` is this object
 * written out; a unit test fails when the two drift apart.
 */
export const THEME_MANIFEST_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://mayo.devyogesh.com/schemas/theme.schema.json',
  title: 'Mayo theme.json',
  type: 'object',
  required: ['slug', 'name', 'version'],
  properties: {
    slug: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 },
    name: { type: 'string', minLength: 1, maxLength: 80 },
    version: { type: 'string', pattern: '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$', maxLength: 30 },
    description: { type: 'string', maxLength: 1000 },
    author: { type: 'string', maxLength: 80 },
    type: { type: 'string', enum: ['builtin', 'astro', 'astro-ssr', 'template'], default: 'template' },
    entry: { type: 'string', maxLength: 200, default: 'server/entry.mjs', description: 'Theme-relative path' },
    assetsDir: { type: 'string', maxLength: 200, default: 'assets', description: 'Theme-relative path' },
    mayo: { type: 'string', maxLength: 60, description: 'Mayo version range, e.g. ">=0.1.0 <2"' },
    recommends: {
      type: 'array', maxItems: 10,
      items: { type: 'object', required: ['slug'], properties: { slug: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 }, version: { type: 'string', maxLength: 60 } } },
    },
    license: { type: 'string', minLength: 1, maxLength: 60, description: 'SPDX id such as MIT' },
    tags: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 30 } },
    parent: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 },
    requires: {
      type: 'object',
      properties: {
        mayo: { type: 'string', maxLength: 60 },
        plugins: {
          type: 'array', maxItems: 20,
          items: { type: 'object', required: ['slug'], properties: { slug: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 }, version: { type: 'string', maxLength: 60 } } },
        },
      },
    },
    supports: { type: 'array', maxItems: 30, items: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 40 } },
    screenshots: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 200, description: 'Theme-relative image path' } },
    settings: {
      type: 'array', maxItems: 100,
      items: {
        type: 'object', required: ['key', 'label', 'type'],
        properties: {
          key: { type: 'string', pattern: '^[a-z][a-z0-9_]*$', maxLength: 60 },
          label: { type: 'string', minLength: 1, maxLength: 80 },
          type: { type: 'string', enum: [...THEME_SETTING_TYPES] },
          group: { type: 'string', minLength: 1, maxLength: 60 },
          options: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 60 } },
          default: { type: ['string', 'number', 'boolean'] },
        },
      },
    },
    regions: {
      type: 'array', maxItems: 30,
      items: { type: 'object', required: ['id', 'label'], properties: { id: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 }, label: { type: 'string', minLength: 1, maxLength: 80 } } },
    },
    templates: {
      type: 'array', maxItems: 50,
      items: {
        type: 'object', required: ['slug', 'name'],
        properties: { slug: { type: 'string', pattern: '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$', maxLength: 60 }, name: { type: 'string', minLength: 1, maxLength: 80 }, for: { type: 'string', enum: ['post', 'page', 'any'] } },
      },
    },
  },
} as const;
