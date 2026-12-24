// Reads the site's navigation as the table of contents of a documentation site (Quire). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   header menu   -> the sidebar: an item with children is a section (its label the section title, its
//                    own link, when it has one, the section's first page), an item without children is a
//                    page; neighbouring top-level pages share one untitled section. Links to the home
//                    page are left out (the site name in the header links there).
//   no menu       -> every published page (except `home`) in one untitled section, by title. Mayo's own
//                    stand-in for a missing header menu (Home plus post-type archives such as "Posts") has
//                    no submenu and links to no page, so a menu like that counts as no menu when the site
//                    has pages.
// The reading order of the sidebar gives the breadcrumbs and the previous / next links.

export interface NavItem {
  label: string;
  href: string;
  children?: NavItem[] | null;
}

export interface DocLink {
  label: string;
  href: string;
}

export interface Section {
  title: string | null;
  links: DocLink[];
}

/** Pages shown at most when there is no header menu (one sidebar should stay readable). */
export const MAX_PAGES = 100;

/**
 * The path a link points to on this site (no query, no hash, no trailing slash), or null for links to
 * another site, `#` placeholders and anything that is not a plain path.
 */
export function pathOf(href: string): string | null {
  const h = href.trim();
  if (!h.startsWith('/') || h.startsWith('//') || h.startsWith('/\\')) return null;
  const path = h.split(/[?#]/)[0]!.replace(/\/+$/, '');
  return path || '/';
}

function link(item: NavItem): DocLink | null {
  const label = typeof item?.label === 'string' ? item.label.trim() : '';
  const href = typeof item?.href === 'string' ? item.href.trim() : '';
  return label && href && href !== '#' && pathOf(href) !== '/' ? { label, href } : null;
}

/** The sidebar sections from the header menu, or from the published pages when there is no menu. */
export function toSections(menu: readonly NavItem[], pages: ReadonlyArray<{ title: string; slug: string; url: string }> = []): Section[] {
  const sections: Section[] = [];
  let loose: Section | null = null;
  const pagePaths = new Set(pages.map((p) => pathOf(p.url)).filter((p): p is string => p !== null && p !== '/'));
  const hasChildren = (item: NavItem) => Array.isArray(item?.children) && item.children.length > 0;
  const toPage = (item: NavItem) => typeof item?.href === 'string' && pagePaths.has(pathOf(item.href) ?? '');
  const standIn = pagePaths.size > 0 && !menu.some((item) => hasChildren(item) || toPage(item));
  for (const item of standIn ? [] : menu) {
    if (!item || typeof item !== 'object') continue;
    const children = Array.isArray(item.children) ? item.children : [];
    if (children.length > 0) {
      loose = null;
      const own = link(item);
      const links = [own, ...children.map(link)].filter((l): l is DocLink => l !== null);
      const title = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : null;
      if (links.length > 0) sections.push({ title, links });
      continue;
    }
    const own = link(item);
    if (!own) continue;
    if (!loose) {
      loose = { title: null, links: [] };
      sections.push(loose);
    }
    loose.links.push(own);
  }
  if (sections.length > 0) return sections;
  const list = pages
    .filter((p) => p.slug !== 'home' && p.title.trim())
    .map((p) => ({ label: p.title.trim(), href: p.url }))
    .sort((a, b) => a.label.localeCompare(b.label))
    .slice(0, MAX_PAGES);
  return list.length > 0 ? [{ title: null, links: list }] : [];
}

/** Every page of the sidebar once, in reading order (links to other sites are left out). */
export function readingOrder(sections: readonly Section[]): Array<DocLink & { section: string | null }> {
  const seen = new Set<string>();
  const out: Array<DocLink & { section: string | null }> = [];
  for (const s of sections) {
    for (const l of s.links) {
      const p = pathOf(l.href);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push({ ...l, section: s.title });
    }
  }
  return out;
}

/** Where a page sits in the docs: its section title and the previous / next pages (null at the ends or off the sidebar). */
export function placeOf(sections: readonly Section[], path: string): { section: string | null; prev: DocLink | null; next: DocLink | null; found: boolean } {
  const order = readingOrder(sections);
  const here = pathOf(path) ?? path;
  const i = order.findIndex((l) => pathOf(l.href) === here);
  if (i < 0) return { section: null, prev: null, next: null, found: false };
  const strip = (l: (typeof order)[number] | undefined): DocLink | null => (l ? { label: l.label, href: l.href } : null);
  return { section: order[i]!.section, prev: strip(order[i - 1]), next: strip(order[i + 1]), found: true };
}
