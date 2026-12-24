// Helpers for the Garland wedding theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Garland's own accent and the wedding parts (the home page facts, the day's
// timeline, the wedding party, the RSVP, story, travel and registry pages, common questions). Themes may
// import only `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, type Question } from './shared/quotes';
import { toParty, toSchedule, type Day, type Member } from './wedding';

export * from './shared/kit';
export * from './wedding';
export type { Question };

/** Garland's own accent (a deep sage green), used while the site keeps Mayo's out-of-the-box primary colour. */
const SAGE = '#3f6b4f';

/**
 * Accent custom properties, checked against Garland's surface colours (#f6f3ec light, #1c211d dark: the
 * hero, the cards and the timeline). They are the harder case, so the accent also passes on the page
 * backgrounds (#fffdf8, #121613).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, SAGE, { light: '#f6f3ec', dark: '#1c211d' });
}

/** The address names read as each part, in order. */
export const DAY_PAGES = ['the-day', 'schedule', 'timeline', 'programme'];
export const PARTY_PAGES = ['wedding-party', 'party'];
export const RSVP_PAGES = ['rsvp'];
export const STORY_PAGES = ['our-story', 'story'];
/** The "Plan your visit" cards on the front page, in order: travel, stay, registry. */
export const VISIT_PAGES = [['travel', 'getting-there'], ['stay', 'accommodation', 'hotels'], ['registry', 'gifts']];

async function firstPage(slugs: string[], viewer?: Viewer): Promise<ThemePost | null> {
  for (const slug of slugs) {
    const page = await getPost('page', slug, viewer);
    if (page) return page;
  }
  return null;
}

/** "RSVP": the `rsvp` page, else `contact`. Null without any. */
export async function getRsvpPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await firstPage(RSVP_PAGES, viewer)) ?? (await getPost('page', 'contact', viewer));
}

/** The day's page and its timeline, or null (also when locked or without a line that starts with a time). */
export async function getTheDay(viewer?: Viewer): Promise<{ page: ThemePost; days: Day[] } | null> {
  const page = await firstPage(DAY_PAGES, viewer);
  if (!page || page.locked) return null;
  const days = toSchedule(page.blocks);
  return days.length > 0 ? { page, days } : null;
}

/** The wedding party page and its members, or null. */
export async function getParty(viewer?: Viewer, limit = 12): Promise<{ page: ThemePost; members: Member[] } | null> {
  const page = await firstPage(PARTY_PAGES, viewer);
  if (!page || page.locked) return null;
  const members = toParty(page.blocks, limit);
  return members.length > 0 ? { page, members } : null;
}

/** The story page (`our-story` or `story`), or null. */
export async function getStory(viewer?: Viewer): Promise<ThemePost | null> {
  return firstPage(STORY_PAGES, viewer);
}

/** The published travel, stay and registry pages that exist, in that order. */
export async function getVisitPages(viewer?: Viewer): Promise<ThemePost[]> {
  const pages = await Promise.all(VISIT_PAGES.map((slugs) => firstPage(slugs, viewer)));
  return pages.filter((p): p is ThemePost => !!p);
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}
