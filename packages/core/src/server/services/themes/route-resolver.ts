import { currentRoutedPage, routedPagePost } from '../routes/themed-page.js';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { eq, inArray } from 'drizzle-orm';
import { lockedPostIds } from '../content/post-access.js';
import { POST_UNLOCK_COOKIE_PREFIX, unlockedPostIds } from '../content/post-password.js';
import {
  getArchivePostType,
  getPostForPreview,
  getPublishedPostBySlug,
  getHomeFeedPage,
  getPostsPerPage,
  getPublishedPosts,
  getPublishedPostsByAuthor,
  getPublishedPostsByDate,
  getPublishedPostsByTerm,
  searchPublishedPosts,
  type PublicPostDTO,
} from '../content/public-content-service.js';
import { checkPreviewToken } from '../content/preview-service.js';
import { getLocaleConfig, getPostTranslations, publicSlug, translationPath } from '../content/i18n-service.js';
import { getSessionCookieName, resolveSession } from '../auth/auth-service.js';
import { mustEnrolMfa } from '../auth/mfa-policy.js';
import type { TemplateRouteKind } from './template-hierarchy.js';
import { resolvePluginPage, type PluginPageViewer } from '../plugins/plugin-pages.js';
import { levelLockedPostIds } from '../plugins/plugin-members.js';
import { dateArchiveOf, type DateArchive } from '../../../shared/seo.js';

export type ThemeRoute = {
  kind: TemplateRouteKind;
  slugOrType?: string;
  status: 200 | 404 | 410;
  locale: string;
  post?: PublicPostDTO;
  posts?: PublicPostDTO[];
  /** Archive pages (`?page=N`): which page this is, and whether an older one exists. */
  page?: number;
  hasNextPage?: boolean;
  archive?: { slug: string; pluralName: string; description: string | null; seoTitle?: string | null; seoDescription?: string | null };
  term?: { taxonomy: string; slug: string; name: string; seoTitle?: string | null; seoDescription?: string | null; canonicalUrl?: string | null; seoRobots?: string | null };
  /** Author archive only: who it is (public fields only, never an email). */
  author?: { username: string; name: string; avatarUrl: string | null };
  /** A date archive (`/2026/12`): the period it lists. */
  dateArchive?: DateArchive;
  query?: string;
  preview?: boolean;
  /** A plugin public page (P1-8): never cache the response. */
  pluginPage?: boolean;
  /** The `view` type of a plugin page (`product`, `cart`, ...): the router offers a theme template `plugin-<type>.astro` first. */
  pluginViewType?: string;
  /** That view itself (already checked), handed to the theme template as `view`. */
  pluginView?: unknown;
  /** Go here instead (same-site path): a plugin page asked for it, or the post has its address in another language. */
  redirect?: string;
  /** 301 for a canonical-address move (the page lives at the other address), 302 otherwise. */
  redirectStatus?: 301 | 302;
};

/** Who is looking. `isMember` wins; otherwise a valid session in the raw `cookie` header counts. Default: anonymous. */
export interface ThemeViewer {
  cookie?: string | null;
  isMember?: boolean;
  /** Signed-in user's role and permissions (set by controllers); otherwise read from the `cookie` session. Used for model read permissions. */
  user?: { id?: string; roleId: string; permissions: string[] } | null;
}

async function viewerSession(viewer: ThemeViewer) {
  const name = getSessionCookieName();
  const raw = (viewer.cookie ?? '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!raw) return null;
  let token = raw;
  try {
    token = decodeURIComponent(raw);
  } catch {
    // keep the raw value
  }
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const db = getDatabase(dbPath).db;
  const session = await resolveSession(db, token);
  // Until a required second factor is enrolled, the session counts as a visitor
  // everywhere except /api/v1/auth/* (same rule as the auth middleware):
  // no members-only text, no plugin-page identity, no model permissions.
  if (session && (await mustEnrolMfa(db, session.user))) return null;
  return session;
}

export async function isMemberViewer(viewer: ThemeViewer = {}): Promise<boolean> {
  if (typeof viewer.isMember === 'boolean') return viewer.isMember;
  return (await viewerSession(viewer)) !== null;
}

/** The viewer's id, role and permissions, or null when anonymous. */
export async function viewerUser(viewer: ThemeViewer = {}): Promise<{ id?: string; roleId: string; permissions: string[] } | null> {
  if (viewer.user !== undefined) return viewer.user;
  return (await viewerSession(viewer))?.user ?? null;
}

/** The signed-in user as plugin pages see it (no email, session or tokens), or null. */
export async function pluginPageUser(viewer: ThemeViewer = {}): Promise<PluginPageViewer | null> {
  const u = (await viewerSession(viewer))?.user;
  return u ? { id: u.id, username: u.username, displayName: u.displayName ?? u.username, roleId: u.roleId, permissions: [...u.permissions] } : null;
}

/** Strips body and custom fields from a members-only post the viewer may not read. */
export function lockForViewer(post: PublicPostDTO, isMember: boolean): PublicPostDTO {
  if (post.locked === true) return post; // already locked (for example by a member level)
  if (post.visibility !== 'members' || isMember) return { ...post, locked: false };
  return { ...post, contentBlocks: [], customFields: {}, locked: true };
}

/** The post-unlock cookies in the viewer's raw `cookie` header, by name. */
function unlockCookiesOf(viewer: ThemeViewer): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const c of (viewer.cookie ?? '').split(';')) {
    const i = c.indexOf('=');
    if (i < 1) continue;
    const k = c.slice(0, i).trim();
    if (!k.startsWith(POST_UNLOCK_COOKIE_PREFIX)) continue;
    try {
      cookies[k] = decodeURIComponent(c.slice(i + 1).trim());
    } catch {
      cookies[k] = c.slice(i + 1).trim();
    }
  }
  return cookies;
}

/**
 * May this viewer read the text of the post? Public posts: yes. Members-only and password posts: only by the rule of
 * `lockedPostIds`. Without a viewer, no. Used for what hangs on a post (its comments) so it follows the post.
 */
export async function viewerMayReadPost(postId: string, viewer?: ThemeViewer): Promise<boolean> {
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const { posts } = schemaFor(db);
  const row = await execGet(db.select({ id: posts.id, visibility: posts.visibility, authorId: posts.authorId }).from(posts).where(eq(posts.id, postId)));
  if (!row) return false;
  if (row.visibility !== 'members' && row.visibility !== 'password') return true;
  if (!viewer) return false;
  const session = await viewerSession(viewer);
  const who = viewer.user !== undefined ? viewer.user : (session?.user ?? null);
  const user = who ? { id: viewer.user?.id ?? session?.user.id ?? '', roleId: who.roleId, permissions: who.permissions } : null;
  return (await lockedPostIds([row], user, unlockCookiesOf(viewer))).size === 0;
}

/** Password-protected posts in `list` that the viewer's unlock cookies open, or whom the viewer may edit. */
async function viewerUnlockedPasswordPosts(list: PublicPostDTO[], viewer: ThemeViewer): Promise<Set<string>> {
  const ids = list.filter((p) => p.visibility === 'password').map((p) => p.id);
  if (ids.length === 0) return new Set();
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const { posts } = schemaFor(db);
  const rows = await execAll(
    db.select({ id: posts.id, visibility: posts.visibility, postPasswordHash: posts.postPasswordHash, authorId: posts.authorId }).from(posts).where(inArray(posts.id, ids))
  );
  const cookies = unlockCookiesOf(viewer);
  const open = await unlockedPostIds(db, rows, cookies);
  const who = viewer.user !== undefined ? viewer.user : ((await viewerSession(viewer))?.user ?? null);
  if (who && (who as { permissions?: string[] }).permissions?.includes('posts:edit-others')) for (const id of ids) open.add(id);
  return open;
}

/** lockForViewer for a list, plus member levels: a members-only post restricted to levels the viewer lacks is locked too. */
export async function lockPostsForViewer(list: PublicPostDTO[], viewer: ThemeViewer = {}): Promise<PublicPostDTO[]> {
  const member = await isMemberViewer(viewer);
  const unlocked = await viewerUnlockedPasswordPosts(list, viewer);
  const out = list.map((p) =>
    p.visibility === 'password'
      ? unlocked.has(p.id) || p.locked === false
        ? { ...p, locked: false }
        : { ...p, contentBlocks: [], customFields: {}, locked: true }
      : lockForViewer(p, member)
  );
  const open = out.filter((p) => p.visibility === 'members' && !p.locked).map((p) => p.id);
  if (open.length === 0) return out;
  const who = viewer.user !== undefined ? viewer.user : ((await viewerSession(viewer))?.user ?? null);
  const levelLocked = await levelLockedPostIds(open, who);
  return out.map((p) => (levelLocked.has(p.id) ? { ...p, contentBlocks: [], customFields: {}, locked: true } : p));
}

/** The `view` a plugin page carries and its type, only when it is a plain template name (a file name part). */
export function pluginViewOf(post: PublicPostDTO): { type: string; view: unknown } | null {
  for (const block of post.contentBlocks as Array<{ type?: unknown; attrs?: { view?: { type?: unknown } } }>) {
    const view = block?.type === 'pluginForm' ? block.attrs?.view : undefined;
    if (typeof view?.type === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(view.type)) return { type: view.type, view };
  }
  return null;
}

export async function resolveRoute(url: URL, viewer: ThemeViewer = {}): Promise<ThemeRoute> {
  let route = await resolveRouteData(url, viewer);
  // A list has no page 99: "not found", not an empty page that search engines keep.
  if ((route.page ?? 1) > 1 && route.posts?.length === 0 && route.kind !== 'search') {
    route = { kind: '404', status: 404, locale: route.locale };
  }
  // A page from Admin → Routes answers this address: the theme only draws the frame around it.
  const routed = currentRoutedPage();
  if (routed) {
    const post = routedPagePost(routed, url.pathname);
    return { kind: 'page', slugOrType: post.slug, status: 200, locale: route.locale, post, pluginPage: true };
  }
  // Slugs, usernames and locales are lowercase: an address that only differs by case
  // (`/POST/Hello-World`) is the same page, so send it to the canonical lowercase
  // address — but only when core content really lives there, never shadowing a
  // case-sensitive plugin or developer page.
  if (route.kind === '404' && !route.preview && /[A-Z]/.test(url.pathname)) {
    const lower = new URL(url.href);
    lower.pathname = url.pathname.toLowerCase();
    const found = await resolveRouteData(lower, viewer);
    if (found.kind !== '404' && !found.redirect) {
      route = { ...found, redirect: lower.pathname + url.search, redirectStatus: 301 };
    }
  }
  // Nothing of the site's own here: a plugin public page may answer (real content always wins).
  if (route.kind === '404' && !route.preview) {
    const page = await resolvePluginPage(url, await pluginPageUser(viewer), viewer.cookie ?? undefined);
    if (page?.kind === 'redirect') return { ...route, status: 200, pluginPage: true, redirect: page.location };
    if (page?.kind === 'page') {
      const found = pluginViewOf(page.post);
      return { kind: 'page', slugOrType: page.post.slug, status: page.status, locale: route.locale, post: page.post, pluginPage: true, ...(found ? { pluginViewType: found.type, pluginView: found.view } : {}) };
    }
  }
  return {
    ...route,
    ...(route.post ? { post: (await lockPostsForViewer([route.post], viewer))[0] } : {}),
    ...(route.posts ? { posts: await lockPostsForViewer(route.posts, viewer) } : {}),
  };
}

async function resolveRouteData(url: URL, viewer: ThemeViewer = {}): Promise<ThemeRoute> {
  // Addresses arrive percent-encoded; slugs are stored decoded (a Gujarati slug
  // must find its post). A malformed escape stays raw and simply matches nothing.
  const rawSegments = url.pathname
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  const dbPath = process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db');
  const { db } = getDatabase(dbPath);
  const localeConfig = await getLocaleConfig(db);

  let activeLocale = localeConfig.defaultLocale;
  let segments = rawSegments;
  if (
    rawSegments.length >= 1 &&
    localeConfig.supportedLocales.includes(rawSegments[0]!) &&
    rawSegments[0] !== localeConfig.defaultLocale
  ) {
    activeLocale = rawSegments[0]!;
    segments = rawSegments.slice(1);
  }

  if (segments.length === 0) {
    // Shortlinks (`/?p=<id>`, `/?page_id=<id>`, as WordPress prints them): one
    // permanent move to the post's real address. Public and already-live only,
    // so a shortlink never reveals a members, password or future-dated slug.
    const shortlinkId = url.searchParams.get('p') ?? url.searchParams.get('page_id');
    if (shortlinkId) {
      const { posts: postsTable } = schemaFor(db);
      const target = await execGet(
        db
          .select({
            slug: postsTable.slug,
            postTypeSlug: postsTable.postTypeSlug,
            locale: postsTable.locale,
            publishedAt: postsTable.publishedAt,
            visibility: postsTable.visibility,
            status: postsTable.status,
          })
          .from(postsTable)
          .where(eq(postsTable.id, shortlinkId))
      );
      const live = target && (!target.publishedAt || target.publishedAt <= new Date().toISOString());
      if (target && live && target.status === 'published' && target.visibility === 'public') {
        const prefix = target.locale && target.locale !== localeConfig.defaultLocale && localeConfig.supportedLocales.includes(target.locale) ? `/${target.locale}` : '';
        const path = target.postTypeSlug === 'page' ? `${prefix}/${target.slug}` : `${prefix}/${target.postTypeSlug}/${target.slug}`;
        return { kind: 'page', status: 200, locale: activeLocale, redirect: encodeURI(path), redirectStatus: 301 };
      }
    }
    const { posts, page, hasNextPage } = await getHomeFeedPage(url.searchParams.get('page'), activeLocale);
    return {
      kind: 'index',
      status: 200,
      locale: activeLocale,
      posts,
      page,
      hasNextPage,
    };
  }

  if (segments.length === 1 && segments[0] === '__preview') {
    // Signed link (revocable) or, for a signed-in editor, `?id=<postId>` straight from the session.
    const token = url.searchParams.get('token');
    let previewId: string | null = null;
    let revoked = false;
    if (token) {
      const checked = await checkPreviewToken(db, token);
      if (checked.status === 'ok') previewId = checked.postId;
      revoked = checked.status === 'revoked';
    } else {
      const wanted = url.searchParams.get('id');
      const who = wanted ? await viewerUser(viewer) : null;
      // Same rule as minting a preview link: only someone who may edit this
      // post (its author, or a posts:edit-others holder) may preview it by id.
      // posts:update alone would let a contributor read every author's drafts.
      if (wanted && who?.permissions.includes('posts:update')) {
        const { posts: postsTable } = schemaFor(db);
        const row = await execGet(
          db.select({ authorId: postsTable.authorId }).from(postsTable).where(eq(postsTable.id, wanted))
        );
        if (row && (who.id === row.authorId || who.roleId === 'super-admin' || who.permissions.includes('posts:edit-others'))) {
          previewId = wanted;
        }
      }
    }
    if (revoked) {
      return { kind: '404', status: 410, locale: activeLocale, preview: true };
    }
    const post = previewId ? await getPostForPreview(previewId) : null;
    if (!post) {
      return {
        kind: '404',
        status: 404,
        locale: activeLocale,
        preview: true,
      };
    }
    return {
      kind: post.postTypeSlug === 'page' ? 'page' : 'single',
      slugOrType: post.postTypeSlug === 'page' ? post.slug : post.postTypeSlug,
      status: 200,
      locale: activeLocale,
      post,
      preview: true,
    };
  }

  const perPage = await getPostsPerPage();
  const page = Math.min(Math.max(Math.floor(Number(url.searchParams.get('page')) || 1), 1), 10_000);
  const offset = (page - 1) * perPage;

  if (segments.length === 1 && segments[0] === 'search') {
    // `?s=` is the WordPress-shaped spelling other tools still link to; `q` wins when both are given.
    const query = url.searchParams.get('q') ?? url.searchParams.get('s') ?? '';
    const found = await searchPublishedPosts(query, { locale: activeLocale, limit: perPage + 1, offset });
    return {
      kind: 'search',
      status: 200,
      locale: activeLocale,
      query,
      posts: found.slice(0, perPage),
      page,
      hasNextPage: found.length > perPage,
    };
  }

  // Date archives (`/2026`, `/2026/12`, `/2026/12/31`). A period with no posts falls through,
  // so a page actually named "2026" (or the 404) still answers instead of an empty archive.
  const dateArchive = dateArchiveOf(segments);
  if (dateArchive) {
    const found = await getPublishedPostsByDate(dateArchive, { limit: perPage + 1, offset, locale: activeLocale });
    if (found.length > 0 || page > 1) {
      return {
        kind: 'date',
        slugOrType: dateArchive.path.slice(1).replaceAll('/', '-'),
        status: 200,
        locale: activeLocale,
        dateArchive,
        archive: {
          slug: 'date',
          pluralName: dateArchive.label,
          description: null,
        },
        posts: found.slice(0, perPage),
        page,
        hasNextPage: found.length > perPage,
      };
    }
  }

  /**
   * The post at this address, in the language of the address. `/gu/<English slug>` leads to the translation,
   * or to the post in its own language when there is none, so that each page has one address.
   */
  const findPost = async (type: string, slug: string): Promise<{ post: PublicPostDTO | null; redirect?: string }> => {
    const post = await getPublishedPostBySlug(type, slug);
    if (!post || localeConfig.supportedLocales.length < 2) return { post };
    const group = await getPostTranslations(db, post.id);
    const own = group.find((t) => t.id === post.id);
    // A post in a language the site no longer lists stays where it is, in the default language.
    if (!own || !localeConfig.supportedLocales.includes(own.locale)) return { post };
    // Without a language in the address it names this post: themes link to `/post/<slug>` in every language.
    const wanted = activeLocale === localeConfig.defaultLocale ? undefined : group.find((t) => t.locale === activeLocale && t.status === 'published');
    const target = wanted ?? own;
    if (target.locale !== activeLocale || publicSlug(target, group, localeConfig.defaultLocale) !== slug) {
      return { post: null, redirect: encodeURI(translationPath(target, group, localeConfig.defaultLocale)) + url.search };
    }
    return { post: target === own ? post : await getPublishedPostBySlug(target.postTypeSlug, target.slug) };
  };
  const moved = (redirect: string): ThemeRoute => ({ kind: 'page', status: 200, locale: activeLocale, redirect, redirectStatus: 301 });
  const localePrefix = activeLocale === localeConfig.defaultLocale ? '' : `/${activeLocale}`;

  if (segments.length === 1) {
    const seg = segments[0]!;
    const { post: pagePost, redirect } = await findPost('page', seg);
    if (redirect) return moved(redirect);
    if (pagePost) {
      return {
        kind: 'page',
        slugOrType: pagePost.slug,
        status: 200,
        locale: activeLocale,
        post: pagePost,
      };
    }
    const { post: postItem, redirect: postRedirect } = await findPost('post', seg);
    if (postRedirect) return moved(postRedirect);
    if (postItem) {
      // A post's one address is /post/<slug> (as feeds, sitemap and menus link it);
      // the bare /<slug> form is a duplicate copy, so it moves there permanently.
      return moved(`${localePrefix}/post/${encodeURIComponent(postItem.slug)}${url.search}`);
    }
    const archiveInfo = await getArchivePostType(seg);
    if (archiveInfo) {
      // One extra row tells whether there is an older page.
      const found = await getPublishedPosts(archiveInfo.slug, perPage + 1, offset, { locale: activeLocale });
      const posts = found.slice(0, perPage);
      return {
        kind: 'archive',
        slugOrType: archiveInfo.slug,
        status: 200,
        locale: activeLocale,
        archive: archiveInfo,
        posts,
        page,
        hasNextPage: found.length > perPage,
      };
    }
  } else if (segments.length === 2 && (segments[0] === 'category' || segments[0] === 'tag')) {
    const taxSlug = segments[0] === 'category' ? 'category' : 'post_tag';
    const res = await getPublishedPostsByTerm(taxSlug, segments[1]!, { limit: perPage + 1, offset, locale: activeLocale });
    if (res.term) {
      return {
        kind: segments[0],
        slugOrType: segments[1]!,
        status: 200,
        locale: activeLocale,
        term: {
          taxonomy: taxSlug,
          slug: res.term.slug,
          name: res.term.name,
          seoTitle: res.term.seoTitle,
          seoDescription: res.term.seoDescription,
          canonicalUrl: res.term.canonicalUrl,
          seoRobots: res.term.seoRobots,
        },
        archive: {
          slug: segments[0],
          pluralName: `${segments[0] === 'category' ? 'Category' : 'Tag'}: ${res.term.name}`,
          description: res.term.description,
          seoTitle: res.term.seoTitle,
          seoDescription: res.term.seoDescription,
        },
        posts: res.items.slice(0, perPage),
        page,
        hasNextPage: res.items.length > perPage,
      };
    }
  } else if (segments.length === 2 && segments[0] === 'author') {
    const res = await getPublishedPostsByAuthor(segments[1]!, { limit: perPage + 1, offset, locale: activeLocale });
    if (res.author) {
      return {
        kind: 'author',
        slugOrType: res.author.username,
        status: 200,
        locale: activeLocale,
        archive: {
          slug: 'author',
          pluralName: `Author: ${res.author.name}`,
          description: `Posts by ${res.author.name}`,
        },
        author: res.author,
        posts: res.items.slice(0, perPage),
        page,
        hasNextPage: res.items.length > perPage,
      };
    }
  } else if (segments.length === 2) {
    const [postTypeSlug, itemSlug] = segments;
    const { post: singlePost, redirect } = await findPost(postTypeSlug!, itemSlug!);
    if (redirect) return moved(redirect);
    if (singlePost && postTypeSlug === 'page') {
      // A page's one address is /<slug>; /page/<slug> is a duplicate copy.
      return moved(`${localePrefix}/${encodeURIComponent(singlePost.slug)}${url.search}`);
    }
    if (singlePost) {
      return {
        kind: singlePost.postTypeSlug === 'page' ? 'page' : 'single',
        slugOrType: singlePost.postTypeSlug === 'page' ? singlePost.slug : singlePost.postTypeSlug,
        status: 200,
        locale: activeLocale,
        post: singlePost,
      };
    }
  }

  return {
    kind: '404',
    status: 404,
    locale: activeLocale,
  };
}
