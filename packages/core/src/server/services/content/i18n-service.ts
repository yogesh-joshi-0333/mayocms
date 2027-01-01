/**
 * @module services/content/i18n-service.ts
 * @description Multilingual content management: locale settings, translation
 * group linking, localized post lookups, and hreflang SEO link generation.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export const LOCALE_CODE_RE = /^[a-z]{2}(?:-[A-Za-z]{2,4})?$/;

export interface LocaleConfig {
  defaultLocale: string;
  supportedLocales: string[];
}

export interface TranslationItem {
  id: string;
  locale: string;
  slug: string;
  title: string;
  postTypeSlug: string;
  status: string;
  visibility: string;
}

export interface HreflangLink {
  locale: string;
  href: string;
}

export async function getLocaleConfig(db: MayoDB): Promise<LocaleConfig> {
  const { siteSettings } = schemaFor(db);
  // Named keys only: the table also holds autosaves, and this runs on every public page.
  const rows = await execAll(db.select().from(siteSettings).where(inArray(siteSettings.key, ['default_locale', 'supported_locales'])));
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const defaultLocale = map.get('default_locale') || 'en';
  let supportedLocales: string[] = [defaultLocale];
  const rawList = map.get('supported_locales');
  if (rawList) {
    try {
      const parsed = JSON.parse(rawList) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        supportedLocales = parsed.map((v) => String(v)).filter((v) => LOCALE_CODE_RE.test(v));
      }
    } catch {
      // keep default
    }
  }
  if (!supportedLocales.includes(defaultLocale)) {
    supportedLocales.unshift(defaultLocale);
  }
  return { defaultLocale, supportedLocales };
}

export async function setLocaleConfig(
  db: MayoDB,
  defaultLocale: string,
  supportedLocales: string[]
): Promise<LocaleConfig> {
  const { siteSettings } = schemaFor(db);
  if (!LOCALE_CODE_RE.test(defaultLocale)) {
    throw new Error(`Invalid default locale '${defaultLocale}'.`);
  }
  const cleanList = Array.from(
    new Set([defaultLocale, ...supportedLocales.filter((l) => LOCALE_CODE_RE.test(l))])
  );

  const upsert = async (key: string, value: string) => {
    const existing = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, key)));
    if (existing) {
      await execRun(db.update(siteSettings).set({ value, isPublic: true }).where(eq(siteSettings.key, key)));
    } else {
      await execRun(db.insert(siteSettings).values({ key, value, isPublic: true }));
    }
  };

  await upsert('default_locale', defaultLocale);
  await upsert('supported_locales', JSON.stringify(cleanList));
  return { defaultLocale, supportedLocales: cleanList };
}

export async function getPostTranslations(db: MayoDB, postId: string): Promise<TranslationItem[]> {
  const { posts } = schemaFor(db);
  const post = await execGet(db.select().from(posts).where(eq(posts.id, postId)));
  if (!post || !post.translationGroupId) {
    return post
      ? [
          {
            id: post.id,
            locale: post.locale,
            slug: post.slug,
            title: post.title,
            postTypeSlug: post.postTypeSlug,
            status: post.status,
            visibility: post.visibility,
          },
        ]
      : [];
  }

  return execAll(
    db
      .select({
        id: posts.id,
        locale: posts.locale,
        slug: posts.slug,
        title: posts.title,
        postTypeSlug: posts.postTypeSlug,
        status: posts.status,
        visibility: posts.visibility,
      })
      .from(posts)
      .where(eq(posts.translationGroupId, post.translationGroupId))
  );
}

export async function linkPostTranslation(
  db: MayoDB,
  sourcePostId: string,
  targetPostId: string
): Promise<{ translationGroupId: string; translations: TranslationItem[] }> {
  const { posts } = schemaFor(db);
  const source = await execGet(db.select().from(posts).where(eq(posts.id, sourcePostId)));
  const target = await execGet(db.select().from(posts).where(eq(posts.id, targetPostId)));
  if (!source || !target) {
    throw new Error('Source or target post not found.');
  }
  if (source.locale === target.locale && source.id !== target.id) {
    throw new Error(`Cannot link two posts with the same locale '${source.locale}'.`);
  }

  const groupId = source.translationGroupId ?? target.translationGroupId ?? randomUUID();
  await execRun(db.update(posts).set({ translationGroupId: groupId }).where(eq(posts.id, source.id)));
  await execRun(db.update(posts).set({ translationGroupId: groupId }).where(eq(posts.id, target.id)));

  return {
    translationGroupId: groupId,
    translations: await getPostTranslations(db, source.id),
  };
}

export function buildHreflangLinks(
  translations: TranslationItem[],
  siteUrl: string,
  defaultLocale: string
): HreflangLink[] {
  const base = siteUrl.replace(/\/+$/, '');
  return translations
    .filter((t) => t.status === 'published')
    .map((t) => ({ locale: t.locale, href: `${base}${encodeURI(translationPath(t, translations, defaultLocale))}` }));
}

/**
 * The slug in a translation's address. Slugs are unique per post type, so "Add translation" saves `about` as
 * `about-gu`; under /gu that ending is not needed. A slug the author chose stays as it is.
 */
export function publicSlug(t: TranslationItem, group: TranslationItem[], defaultLocale: string): string {
  if (t.locale === defaultLocale) return t.slug;
  const source = group.find((o) => o.locale === defaultLocale && o.status === 'published' && o.postTypeSlug === t.postTypeSlug);
  return source && t.slug.toLowerCase() === `${source.slug}-${t.locale}`.toLowerCase() ? source.slug : t.slug;
}

/** Address of a post in its own language, not encoded: `/about`, `/gu/about`, `/gu/post/hello`. */
export function translationPath(t: TranslationItem, group: TranslationItem[], defaultLocale: string): string {
  const slug = publicSlug(t, group, defaultLocale);
  return `${t.locale === defaultLocale ? '' : `/${t.locale}`}${t.postTypeSlug === 'page' ? '' : `/${t.postTypeSlug}`}/${slug}`;
}

/** Name of a language in that language ("ગુજરાતી"), or its code when unknown. */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
    // Many languages write their own name in small letters ("français"); beside "English" it needs a capital.
    return name === code ? code : name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return code;
  }
}

// On globalThis because the Astro SSR bundles carry their own copy of this module.
const g = globalThis as unknown as { __mayo_public_path__?: AsyncLocalStorage<string> };
const pathStore = (g.__mayo_public_path__ ??= new AsyncLocalStorage<string>());

/** Makes the address of the page known to the menu, so that its links keep the language in every theme. */
export function publicPathMiddleware() {
  return (req: Request, _res: Response, next: NextFunction): void => pathStore.run(req.path, () => next());
}

/** Address of the page being answered, or `/`. */
export const currentPublicPath = (): string => pathStore.getStore() ?? '/';

/** Splits `/gu/about` into its language and the rest. */
export function splitLocale(path: string, config: LocaleConfig): { locale: string; segments: string[] } {
  const segments = path.split('/').filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  const first = segments[0];
  return first !== undefined && first !== config.defaultLocale && config.supportedLocales.includes(first)
    ? { locale: first, segments: segments.slice(1) }
    : { locale: config.defaultLocale, segments };
}

/**
 * The same page in another language: the home page, a list, or the published translation of a post.
 * Null when there is none, or when the address is not the site's own content.
 */
export async function localizePath(
  db: MayoDB,
  config: LocaleConfig,
  path: string,
  locale: string
): Promise<{ path: string; title?: string; sourceTitle?: string } | null> {
  const { segments } = splitLocale(path, config);
  const prefix = locale === config.defaultLocale ? '' : `/${locale}`;
  if (segments.length === 0) return { path: prefix || '/' };
  if (segments.length > 2) return null;
  const same = { path: encodeURI(`${prefix}/${segments.join('/')}`) };
  if (segments.length === 1 && segments[0] === 'search') return same;
  if (segments.length === 2 && (segments[0] === 'category' || segments[0] === 'tag')) return same;

  const { customPostTypes, posts } = schemaFor(db);
  const slug = segments.at(-1)!;
  const types = segments.length === 2 ? [segments[0]!] : ['page', 'post'];
  const found = await execAll(
    db
      .select({ id: posts.id, type: posts.postTypeSlug })
      .from(posts)
      .where(and(eq(posts.slug, slug), eq(posts.status, 'published'), inArray(posts.postTypeSlug, types)))
  );
  const hit = found.find((p) => p.type === types[0]) ?? found[0];
  if (hit) {
    const group = await getPostTranslations(db, hit.id);
    const target = group.find((t) => t.locale === locale && t.status === 'published');
    if (!target) return null;
    return { path: encodeURI(translationPath(target, group, config.defaultLocale)), title: target.title, sourceTitle: group.find((t) => t.id === hit.id)?.title };
  }
  if (segments.length === 2) return null;
  const type = await execGet(db.select({ hasArchive: customPostTypes.hasArchive }).from(customPostTypes).where(eq(customPostTypes.slug, slug)));
  return type?.hasArchive ? same : null;
}
