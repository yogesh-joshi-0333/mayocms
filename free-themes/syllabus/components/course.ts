// Reads a normal post as a course (Syllabus course site theme). Imports only the kit's anchors helper (no
// Mayo imports), so tests/unit/free-themes.test.ts can check it without a build.
//
//   A course is a post in the category `courses` (or `course`). Inside the post:
//   - facts:   lines "Label: value" with a known label, alone in their paragraph (one per line or one per
//              paragraph): Level, Duration (or Length), Lessons, Starts (or Start date), Format, Language,
//              Certificate, Price (or Cost). A price may carry a sale: "Price: $49 (was $79)"; "Free" works.
//   - outline: every level 2 heading is a module; its lessons are the level 3 headings under it, or, when
//              it has none, the items of the first list under it. A lesson written as a link goes to that
//              address (a lesson post or page).
//   - enrol:   the first button block (a payment link, a sign-up form). Without one the theme sends the
//              visitor to the `enrol` page (or `contact`) with the course in the address.
import { headingAnchors } from './shared/anchors';

export interface Fact {
  label: string;
  value: string;
}

export interface CoursePrice {
  price: string;
  was: string | null;
}

export interface Course {
  /** Facts other than the price, in the order written ("Level", "Beginner"). */
  facts: Fact[];
  price: CoursePrice | null;
  enrol: { href: string; label: string } | null;
}

export interface Lesson {
  title: string;
  /** The lesson's own address when it was written as a link, else null. */
  href: string | null;
}

export interface Module {
  title: string;
  /** The id Blocks.astro gives the heading with `anchors`, for "#id" links. */
  id: string;
  lessons: Lesson[];
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  marks?: unknown;
  content?: unknown;
}

/** Category slugs that make a post a course. */
export const COURSE_CATEGORIES = ['courses', 'course'];

/** Known fact labels (lower case) and how the theme shows them. */
const LABELS: Record<string, string> = {
  level: 'Level',
  duration: 'Duration',
  length: 'Duration',
  lessons: 'Lessons',
  starts: 'Starts',
  'start date': 'Starts',
  format: 'Format',
  language: 'Language',
  certificate: 'Certificate',
  price: 'Price',
  cost: 'Price',
};
const AMOUNT = String.raw`(?:from\s+)?(?:[$£€¥₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$£€¥₹]|usd|eur|gbp|inr|aud|cad)|free)`;
const PRICE = new RegExp(String.raw`^(${AMOUNT})(?:\s*\(?\s*was\s+(${AMOUNT})\s*\)?)?$`, 'iu');
const FACT = /^([\p{L} ]{2,20}?)\s*:\s*(.+)$/u;
const MAX_VALUE = 60;
const MAX_TITLE = 120;
const MAX_LABEL = 40;
const MAX_LESSONS = 50;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function tidy(amount: string): string {
  return amount.replace(/^free$/i, 'Free').replace(/^from\b/i, 'From');
}

function textOf(n: Node): string {
  if (typeof n.text === 'string') return n.text;
  return Array.isArray(n.content) ? n.content.filter(isNode).map(textOf).join('') : '';
}

/** The first link address inside a node (a text with a link mark), or null. */
function linkOf(n: Node): string | null {
  if (Array.isArray(n.marks)) {
    for (const m of n.marks.filter(isNode)) {
      const href = m.type === 'link' && isNode(m.attrs) ? (m.attrs as { href?: unknown }).href : null;
      if (typeof href === 'string' && href.trim() && href.trim() !== '#') return href.trim();
    }
  }
  if (!Array.isArray(n.content)) return null;
  for (const c of n.content.filter(isNode)) {
    const href = linkOf(c);
    if (href) return href;
  }
  return null;
}

/** The text lines of a paragraph, split at hard breaks. */
function linesOf(node: Node): string[] {
  const lines: string[] = [''];
  for (const c of Array.isArray(node.content) ? node.content.filter(isNode) : []) {
    if (c.type === 'hardBreak') lines.push('');
    else lines[lines.length - 1] += textOf(c);
  }
  return lines.map(clean).filter(Boolean);
}

/** A price value ("$49 (was $79)", "free"), or null. */
export function parseCoursePrice(value: string): CoursePrice | null {
  const m = PRICE.exec(clean(value));
  return m ? { price: tidy(m[1]!), was: m[2] ? tidy(m[2]) : null } : null;
}

/** One "Label: value" line with a known label, or null. */
export function parseFact(line: string): Fact | null {
  const m = FACT.exec(clean(line));
  if (!m) return null;
  const label = LABELS[m[1]!.toLowerCase().trim()];
  if (!label || (label === 'Price' && !parseCoursePrice(m[2]!))) return null;
  return { label, value: m[2]!.slice(0, MAX_VALUE) };
}

/** True for a paragraph whose every line is a fact (the course box shows those, so the body hides them). */
function isFactParagraph(b: Node): boolean {
  if (b.type !== 'paragraph') return false;
  const lines = linesOf(b);
  return lines.length > 0 && lines.every((l) => parseFact(l) !== null);
}

/** True when one of the post's category slugs is a course category. */
export function isCourse(categorySlugs: string[]): boolean {
  return categorySlugs.some((s) => COURSE_CATEGORIES.includes(s));
}

/** The course facts of a post's blocks (see the top of this file). */
export function toCourse(blocks: unknown): Course {
  const course: Course = { facts: [], price: null, enrol: null };
  if (!Array.isArray(blocks)) return course;
  const seen = new Set<string>();
  for (const block of blocks.filter(isNode)) {
    if (isFactParagraph(block)) {
      for (const fact of linesOf(block).map(parseFact)) {
        if (!fact || seen.has(fact.label)) continue;
        if (fact.label === 'Price') {
          course.price = parseCoursePrice(fact.value);
        } else {
          course.facts.push(fact);
        }
        seen.add(fact.label);
      }
    }
    if (!course.enrol && block.type === 'button' && isNode(block.attrs)) {
      const attrs = block.attrs as { url?: unknown; label?: unknown };
      const href = typeof attrs.url === 'string' ? attrs.url.trim() : '';
      const label = typeof attrs.label === 'string' ? clean(attrs.label).slice(0, MAX_LABEL) : '';
      if (href && href !== '#') course.enrol = { href, label: label || 'Enrol now' };
    }
  }
  return course;
}

/** The modules and lessons of a course (see the top of this file); [] when it has no level 2 heading. */
export function toOutline(blocks: unknown): Module[] {
  if (!Array.isArray(blocks)) return [];
  const ids = headingAnchors(blocks);
  const modules: Array<Module & { fromHeadings: boolean; listDone: boolean }> = [];
  let h = 0;
  for (const block of blocks.filter(isNode)) {
    if (block.type === 'heading') {
      const anchor = ids[h++];
      const level = Math.min(6, Math.max(2, Number(isNode(block.attrs) ? (block.attrs as { level?: unknown }).level : 2) || 2));
      const title = clean(textOf(block)).slice(0, MAX_TITLE);
      if (level === 2) {
        if (title) modules.push({ title, id: anchor?.id ?? 'section', lessons: [], fromHeadings: false, listDone: false });
        continue;
      }
      const mod = modules[modules.length - 1];
      if (level === 3 && mod && title) {
        if (!mod.fromHeadings) mod.lessons = [];
        mod.fromHeadings = true;
        mod.lessons.push({ title, href: linkOf(block) });
      }
      continue;
    }
    const mod = modules[modules.length - 1];
    if (!mod || mod.fromHeadings || mod.listDone || (block.type !== 'bulletList' && block.type !== 'orderedList')) continue;
    mod.listDone = true;
    for (const item of Array.isArray(block.content) ? block.content.filter(isNode) : []) {
      const title = clean(textOf(item)).slice(0, MAX_TITLE);
      if (title) mod.lessons.push({ title, href: linkOf(item) });
    }
  }
  return modules.map(({ title, id, lessons }) => ({ title, id, lessons: lessons.slice(0, MAX_LESSONS) }));
}

/** How many lessons an outline has. */
export function lessonCount(outline: Module[]): number {
  return outline.reduce((n, m) => n + m.lessons.length, 0);
}

/** The blocks without the fact paragraphs and the enrol button that the course box already shows. */
export function withoutCourseParts(blocks: unknown[], course: Course): unknown[] {
  let enrolGone = !course.enrol;
  return blocks.filter((b) => {
    if (!isNode(b)) return true;
    if (isFactParagraph(b)) return false;
    if (!enrolGone && b.type === 'button' && isNode(b.attrs) && (b.attrs as { url?: unknown }).url === course.enrol!.href) {
      enrolGone = true;
      return false;
    }
    return true;
  });
}

/** Where a course without its own enrol button sends the visitor: the enrol page with the course named. */
export function enrolHref(pageUrl: string, courseSlug: string): string {
  return `${pageUrl}?course=${encodeURIComponent(courseSlug)}`;
}
