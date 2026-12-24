// Helpers for the Syllabus course site theme: the shared kit (components/shared/kit.ts, from
// free-themes/_shared) plus Syllabus's own accent and the course parts (courses, the enrol page, the
// teacher page, students' quotes and common questions). Themes may import only `mayocms/theme`, `astro`
// and relative files.
import { getPluginData, getPost, getPosts, getTerms, type ThemePost } from 'mayocms/theme';
import { accentTokensFor, type Viewer } from './shared/kit';
import { toQuestions, toQuotes, type Question, type Quote } from './shared/quotes';
import { COURSE_CATEGORIES, isCourse, lessonCount, toCourse, toOutline, type Course, type Module } from './course';

export * from './shared/kit';
export * from './course';
export type { Question, Quote };

/** Syllabus's own accent (a deep blue), used while the site keeps Mayo's out-of-the-box primary colour. */
const BLUE = '#1d4ed8';

/**
 * Accent custom properties, checked against Syllabus's surface colours (#f1f5fe light, #141c2e dark: the
 * hero, the course box and the outline). They are the harder case, so the accent also passes on the page
 * backgrounds (#ffffff, #0b1120).
 */
export function accentTokens(color: string | null | undefined): string {
  return accentTokensFor(color, BLUE, { light: '#f1f5fe', dark: '#141c2e' });
}

/** The course category of the site: the first of COURSE_CATEGORIES that exists, or null. */
export async function getCourseCategory(): Promise<{ slug: string; name: string; description: string | null } | null> {
  const terms = await getTerms('category');
  for (const slug of COURSE_CATEGORIES) {
    const term = terms.find((t) => t.slug === slug);
    if (term) return { slug: term.slug, name: term.name, description: term.description ?? null };
  }
  return null;
}

/** The newest courses (posts in the course category), at most `limit`. */
export async function getCourses(limit: number, viewer?: Viewer): Promise<ThemePost[]> {
  const cat = await getCourseCategory();
  return cat ? getPosts({ term: { taxonomy: 'category', slug: cat.slug }, limit, viewer }) : [];
}

export interface CourseInfo {
  course: Course;
  outline: Module[];
  /** The "Lessons" fact when the owner wrote one, else the lessons counted in the outline (0: none). */
  lessons: string | number;
}

/** The course facts of a post, or null when the post is not in a course category. A locked post shows none. */
export async function courseOf(post: Pick<ThemePost, 'id' | 'blocks' | 'locked'>): Promise<CourseInfo | null> {
  const categories = await getTerms('category', { postId: post.id });
  if (!isCourse(categories.map((c) => c.slug))) return null;
  const blocks = post.locked ? [] : post.blocks;
  const course = toCourse(blocks);
  const outline = toOutline(blocks);
  const written = course.facts.find((f) => f.label === 'Lessons');
  return { course: { ...course, facts: course.facts.filter((f) => f.label !== 'Lessons') }, outline, lessons: written?.value ?? lessonCount(outline) };
}

/** Where a course without its own button sends the visitor: the published `enrol` page, else `contact`. */
export async function getEnrolPage(viewer?: Viewer): Promise<ThemePost | null> {
  return (await getPost('page', 'enrol', viewer)) ?? (await getPost('page', 'contact', viewer));
}

/** The published `about` page ("Meet your teacher"), or null. */
export async function getAboutPage(viewer?: Viewer): Promise<ThemePost | null> {
  return getPost('page', 'about', viewer);
}

/** Quotes from students, from the free FAQ and Testimonials plugin (`mayo-faq`), [] without it. */
export async function getReviews(limit = 3): Promise<Quote[]> {
  return toQuotes(await getPluginData('mayo-faq', 'testimonials', { limit }), limit);
}

/** Common questions from the same plugin (its `faq` data), [] without it. */
export async function getQuestions(limit = 4): Promise<Question[]> {
  return toQuestions(await getPluginData('mayo-faq', 'faq', { limit }), limit);
}
