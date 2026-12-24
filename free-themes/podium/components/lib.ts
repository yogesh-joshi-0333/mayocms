// Helpers for the Podium event and conference theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Podium's own accent and the event parts (the home page facts, the schedule,
// speakers, tickets and sponsors pages, common questions and other events). Themes may import only
// `mayocms/theme`, `astro` and relative files.
import { getPluginData, getPluginPart, getPost, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, type Question } from './shared/quotes';
import { firstButton, toSchedule, toSpeakers, toSponsors, toTickets, type Day, type Speaker, type SponsorGroup, type Ticket } from './event';

export * from './shared/kit';
export * from './event';
export type { Question };

/** Podium's own accent (a deep magenta), used while the site keeps Mayo's out-of-the-box primary colour. */
const MAGENTA = '#a21caf';

/**
 * Accent custom properties, checked against Podium's surface colours (#fbf3fc light, #22142a dark: the
 * hero, the ticket cards and the timetable). They are the harder case, so the accent also passes on the
 * page backgrounds (#ffffff, #120a17).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, MAGENTA, { light: '#fbf3fc', dark: '#22142a' });
}

/** The address names read as each part, in order. */
export const SCHEDULE_PAGES = ['schedule', 'agenda', 'programme', 'program'];
export const TICKET_PAGES = ['tickets', 'registration'];
export const SPEAKER_PAGES = ['speakers'];
export const SPONSOR_PAGES = ['sponsors', 'partners'];

async function firstPage(slugs: string[], viewer?: Viewer): Promise<ThemePost | null> {
  for (const slug of slugs) {
    const page = await getPost('page', slug, viewer);
    if (page) return page;
  }
  return null;
}

/** "Get tickets": the `tickets` (or `registration`) page, else `contact`. Null without any. */
export async function getTicketPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await firstPage(TICKET_PAGES, viewer)) ?? (await getPost('page', 'contact', viewer));
}

export interface TicketInfo {
  page: ThemePost;
  tickets: Ticket[];
  /** Where a ticket button goes: the page's first button (a ticket shop), else the page itself. */
  buyUrl: string;
}

/** The tickets page and its ticket cards (none for `contact`, a locked page or one without prices). */
export async function getTickets(viewer?: Viewer): Promise<TicketInfo | null> {
  const page = await getTicketPage(viewer);
  if (!page) return null;
  const readable = !page.locked && page.slug !== 'contact';
  return { page, tickets: readable ? toTickets(page.blocks) : [], buyUrl: (readable && firstButton(page.blocks)?.href) || page.url };
}

/** The schedule page and its days, or null (also when locked or without a session line). */
export async function getSchedule(viewer?: Viewer): Promise<{ page: ThemePost; days: Day[] } | null> {
  const page = await firstPage(SCHEDULE_PAGES, viewer);
  if (!page || page.locked) return null;
  const days = toSchedule(page.blocks);
  return days.length > 0 ? { page, days } : null;
}

/** The speakers page and its speakers, or null. */
export async function getSpeakers(viewer?: Viewer, limit = 12): Promise<{ page: ThemePost; speakers: Speaker[] } | null> {
  const page = await firstPage(SPEAKER_PAGES, viewer);
  if (!page || page.locked) return null;
  const speakers = toSpeakers(page.blocks, limit);
  return speakers.length > 0 ? { page, speakers } : null;
}

/** The sponsors page and its groups of names, or null. */
export async function getSponsors(viewer?: Viewer): Promise<{ page: ThemePost; groups: SponsorGroup[] } | null> {
  const page = await firstPage(SPONSOR_PAGES, viewer);
  if (!page || page.locked) return null;
  const groups = toSponsors(page.blocks);
  return groups.length > 0 ? { page, groups } : null;
}

/** Common questions from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}

/** Other events as HTML from the free Events Calendar plugin (`mayo-events`), or '' without it. */
export async function getEventsHtml(limit = 3): Promise<string> {
  return getPluginPart('mayo-events', 'upcoming', { limit });
}
