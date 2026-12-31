export function routerPageSource(opts: { defaultTemplatesDir: string }): string {
  const defaultDir = opts.defaultTemplatesDir.replaceAll('\\', '/').replace(/\/+$/, '');

  return `---
import { getAlternates, getMissingPageSuggestions, getRouteSeo, getSite, resolveRoute } from 'mayocms/theme';
import HomeTemplate from '${defaultDir}/HomeTemplate.astro';
import SinglePostTemplate from '${defaultDir}/SinglePostTemplate.astro';
import PageTemplate from '${defaultDir}/PageTemplate.astro';
import ArchiveTemplate from '${defaultDir}/ArchiveTemplate.astro';
import SearchTemplate from '${defaultDir}/SearchTemplate.astro';
import NotFoundTemplate from '${defaultDir}/NotFoundTemplate.astro';

function getCandidates(kind: string, slugOrType?: string): string[] {
  switch (kind) {
    case 'index':
      return ['index'];
    case 'single':
      return slugOrType ? [\`single-\${slugOrType}\`, 'single'] : ['single'];
    case 'page':
      return slugOrType ? [\`page-\${slugOrType}\`, 'page'] : ['page'];
    case 'archive':
      return slugOrType ? [\`archive-\${slugOrType}\`, 'archive'] : ['archive'];
    case 'category':
      return slugOrType ? [\`category-\${slugOrType}\`, 'category', 'archive'] : ['category', 'archive'];
    case 'tag':
      return slugOrType ? [\`tag-\${slugOrType}\`, 'tag', 'archive'] : ['tag', 'archive'];
    case 'author':
      return slugOrType ? [\`author-\${slugOrType}\`, 'author', 'archive'] : ['author', 'archive'];
    case 'date':
      return ['date', 'archive'];
    case 'search':
      return ['search', 'archive'];
    case '404':
    default:
      return ['404'];
  }
}

// Members-only posts come back locked (no body, no fields) unless the cookie holds a valid session.
const route = await resolveRoute(Astro.url, { cookie: Astro.request.headers.get('cookie') });
if (route.redirect) return Astro.redirect(route.redirect, route.redirectStatus ?? 302);
const site = await getSite();
Astro.response.status = route.status;
// Plugin public pages (and members-only posts) differ per viewer: never cached.
if (route.pluginPage || route.post?.visibility === 'members' || route.post?.visibility === 'password') {
  Astro.response.headers.set('Cache-Control', 'private, no-store');
}
// Draft previews are private: never cached, never indexed.
if (route.preview) {
  Astro.response.headers.set('Cache-Control', 'private, no-store');
  Astro.response.headers.set('X-Robots-Tag', 'noindex, nofollow');
}
const isMembersLocked = route.post?.locked === true;
// Tells the theme's lock box which post to unlock (password posts get a form); never the body.
if (route.post?.locked === true) {
  Astro.locals.mayoLock = { id: route.post.id, postType: route.post.postTypeSlug, visibility: route.post.visibility };
}
// <MayoHead /> prints these as <link rel="alternate" hreflang>; themes read mayoLang for <html lang>.
Astro.locals.mayoLang = route.locale;
if (route.post) {
  const alternates = await getAlternates(route.post.id, Astro.url.origin);
  if (alternates.length > 0) {
    Astro.locals.mayoAlternates = alternates;
    Astro.response.headers.set('Link', alternates.map((a) => \`<\${a.href}>; rel="alternate"; hreflang="\${a.locale}"\`).join(', '));
  }
}
Astro.response.headers.set('Content-Language', route.locale);
// Breadcrumb JSON-LD and rel=prev/next, printed by <MayoHead />.
Object.assign(Astro.locals, await getRouteSeo(route, Astro.url));
// Only a noindex instruction becomes a header: an indexable page needs no
// X-Robots-Tag, and the index meta must never overwrite the noindex header
// the server set when indexing is switched off in Settings.
if (Astro.locals.mayoRobots?.includes('noindex') && !Astro.response.headers.has('X-Robots-Tag')) {
  Astro.response.headers.set('X-Robots-Tag', Astro.locals.mayoRobots);
}
// Search and missing pages: noindex header beside the meta getRouteSeo set.
if (route.kind === 'search' || route.status === 404 || route.status === 410) {
  Astro.response.headers.set('X-Robots-Tag', 'noindex, follow');
}
// Similar public pages for the 404 template ("did you mean…?").
const suggestions =
  route.status === 404 || route.status === 410
    ? await getMissingPageSuggestions(Astro.url.pathname, route.locale)
    : [];
Astro.locals.mayoSuggestions = suggestions;
if (Astro.locals.mayoAlternates && !Astro.response.headers.has('Link')) {
  Astro.response.headers.set('Link', Astro.locals.mayoAlternates.map((h) => \`<\${h.href}>; rel="alternate"; hreflang="\${h.locale}"\`).join(', '));
}

const templateModules = import.meta.glob('../templates/*.astro');
// A plugin page with a view first looks for the theme's own template plugin-<type>.astro; without one, Mayo's part is printed.
const candidates = [...(route.pluginViewType ? [\`plugin-\${route.pluginViewType}\`] : []), ...getCandidates(route.kind, route.slugOrType), 'index'];

let matchedName: string | null = null;
let MatchedTemplate: ((props: Record<string, unknown>) => unknown) | null = null;

for (const candidate of candidates) {
  const key = \`../templates/\${candidate}.astro\`;
  const loader = templateModules[key];
  if (loader) {
    const mod = (await loader()) as { default: (props: Record<string, unknown>) => unknown };
    MatchedTemplate = mod.default;
    matchedName = candidate;
    break;
  }
}

const fallbackName =
  route.kind === 'index'
    ? 'HomeTemplate'
    : route.kind === 'search'
      ? 'SearchTemplate'
      : route.kind === 'page'
        ? 'PageTemplate'
        : route.kind === 'single'
          ? 'SinglePostTemplate'
          : route.kind === 'archive' || route.kind === 'category' || route.kind === 'tag' || route.kind === 'author' || route.kind === 'date'
            ? 'ArchiveTemplate'
            : 'NotFoundTemplate';

Astro.response.headers.set('X-Mayo-Template', matchedName ?? fallbackName);

const fallbackSettings = {
  siteTitle: site.title,
  siteTagline: site.tagline,
  brandName: site.brandName,
  primaryColor: site.color,
  logoUrl: site.logoUrl,
  faviconUrl: '',
  footerText: '',
  fontFamily: 'system' as const,
  commentsEnabled: false,
  registrationOpen: false,
  timezone: site.timezone,
  dateFormat: site.dateFormat,
};
---{
  MatchedTemplate ? (
    <MatchedTemplate
      route={route}
      site={site}
      post={route.post}
      posts={route.posts ?? []}
      archive={route.archive}
      term={route.term}
      query={route.query ?? ''}
      view={route.pluginView}
      suggestions={suggestions}
    />
  ) : route.kind === 'index' ? (
    <HomeTemplate settings={fallbackSettings} recentPosts={route.posts ?? []} page={route.page} hasNextPage={route.hasNextPage} />
  ) : route.kind === 'search' ? (
    <SearchTemplate query={route.query ?? ''} items={route.posts ?? []} settings={fallbackSettings} page={route.page} hasNextPage={route.hasNextPage} />
  ) : route.kind === 'page' && route.post ? (
    <PageTemplate page={route.post} settings={fallbackSettings} isMembersLocked={isMembersLocked} />
  ) : route.kind === 'single' && route.post ? (
    <SinglePostTemplate post={route.post} settings={fallbackSettings} isMembersLocked={isMembersLocked} />
  ) : route.archive ? (
    <ArchiveTemplate archive={route.archive} items={route.posts ?? []} settings={fallbackSettings} page={route.page} hasNextPage={route.hasNextPage} />
  ) : (
    <NotFoundTemplate settings={fallbackSettings} suggestions={suggestions} status={route.status} />
  )
}
`;
}
