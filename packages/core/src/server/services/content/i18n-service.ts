/**
 * @module services/content/i18n-service.ts
 * @description Multilingual content management: locale settings, translation
 * group linking, localized post lookups, and hreflang SEO link generation.
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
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
  const rows = await execAll(db.select().from(siteSettings));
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
    .map((t) => {
      const path = t.postTypeSlug === 'page' ? `/${t.slug}` : `/${t.postTypeSlug}/${t.slug}`;
      const prefix = t.locale === defaultLocale ? '' : `/${t.locale}`;
      return {
        locale: t.locale,
        href: `${base}${prefix}${path}`,
      };
    });
}
