// Helpers for the Vita theme: the shared kit (components/shared/kit.ts, from free-themes/_shared) plus
// Vita's own accent and the resume parts (components/resume.ts). Themes may import only `mayocms/theme`,
// `astro` and relative files.
import { getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { contactLinksOf, toEntries, toSkillGroups, type ContactLink, type Entry, type SkillGroup } from './resume';

export * from './shared/kit';
export { contactLinksOf, toEntries, toSkillGroups, type ContactLink, type Entry, type SkillGroup };

/** Vita's own accent (a deep teal), used while the site keeps Mayo's out-of-the-box primary colour. */
const TEAL = '#0d6873';

/**
 * Accent custom properties, checked against Vita's surface colours (#eceff3 light, #1b1f24 dark: the
 * hero band and the skill chips). They are the harder case, so the accent also passes on the page
 * backgrounds (#f7f8fa, #121417).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, TEAL, { light: '#eceff3', dark: '#1b1f24' });
}

/** A published page of the resume, or null (missing, or members-only for this visitor). */
async function openPage(slug: string, viewer?: Viewer): Promise<ThemePost | null> {
  const page = await getPost('page', slug, viewer);
  return page && !page.locked ? page : null;
}

/** The `experience` page (or `work`) read as timeline entries. */
export async function getExperience(viewer?: Viewer, limit?: number): Promise<{ page: ThemePost; entries: Entry[] } | null> {
  const page = (await openPage('experience', viewer)) ?? (await openPage('work', viewer));
  return page ? { page, entries: toEntries(page.blocks, limit) } : null;
}

/** The `education` page read as timeline entries. */
export async function getEducation(viewer?: Viewer, limit?: number): Promise<{ page: ThemePost; entries: Entry[] } | null> {
  const page = await openPage('education', viewer);
  return page ? { page, entries: toEntries(page.blocks, limit) } : null;
}

/** The `skills` page read as skill groups. */
export async function getSkills(viewer?: Viewer): Promise<{ page: ThemePost; groups: SkillGroup[] } | null> {
  const page = await openPage('skills', viewer);
  return page ? { page, groups: toSkillGroups(page.blocks) } : null;
}

/** The links of the `contact` page (email, phone, web), for the hero and the footer of the printed CV. */
export async function getContactLinks(viewer?: Viewer): Promise<ContactLink[]> {
  const page = await openPage('contact', viewer);
  return page ? contactLinksOf(page.blocks) : [];
}
