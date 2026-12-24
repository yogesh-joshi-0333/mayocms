// Reads the owner's normal pages as the parts of a wedding site (Garland theme). No Mayo imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   home page    -> wedding facts: lines "Label: value" alone in their paragraph with a known label: Date
//                   (or When), Time (or Ceremony), Venue (or Where, Location, Address), City, Dress code (or
//                   Dress, Attire). They show in the front-page hero.
//   the-day page -> the timeline of the day (also `schedule`, `timeline`, `programme`): every heading starts
//                   a day ("Friday · Welcome dinner"), every line (paragraph line or list item) that starts
//                   with a time is a moment: "3:30 pm Ceremony — Rose garden", "17:00–19:00 Drinks · Terrace".
//                   Text after the title (" — ", " · ") is its detail. Lines without a time are left out.
//   party page   -> the wedding party (`wedding-party` or `party`): every heading is a name, the first text
//                   under it the role ("Maid of honour, sister of the bride"), the first picture the photo.
//                   A page without headings: every list item "Name — role" is one.

export interface Fact {
  label: string;
  value: string;
}

export interface Session {
  /** "09:00" or "09:00–09:45", as written (a hyphen between two times becomes an en dash). */
  time: string;
  title: string;
  /** Place or note after the title, joined with " · "; null without. */
  detail: string | null;
}

export interface Day {
  /** The heading above the sessions ("Friday · Welcome dinner"), null for moments above every heading. */
  title: string | null;
  sessions: Session[];
}

export interface Member {
  name: string;
  role: string | null;
  /** The raw picture address as written; the theme passes it through sanitizeHref before use. */
  photo: { src: string; alt: string } | null;
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const LABELS: Record<string, string> = {
  date: 'Date',
  when: 'Date',
  time: 'Time',
  ceremony: 'Time',
  venue: 'Venue',
  where: 'Venue',
  location: 'Venue',
  address: 'Venue',
  city: 'City',
  'dress code': 'Dress code',
  dress: 'Dress code',
  attire: 'Dress code',
};
const FACT = /^([\p{L} ]{2,20}?)\s*:\s*(.+)$/u;
const CLOCK = String.raw`\d{1,2}(?:[:.]\d{2})?\s?(?:[ap]\.?m\.?)?`;
// A session line: a clock time (with minutes or am/pm), an optional end time, then the title.
const SESSION = new RegExp(String.raw`^(\d{1,2}[:.]\d{2}(?:\s?[ap]\.?m\.?)?|\d{1,2}\s?[ap]\.?m\.?)(?:\s*[–—-]\s*(${CLOCK}))?(?:\s*[—–-]\s*|\s*:\s+|\s+)(\S.*)$`, 'iu');
const DETAIL = /\s+[—–-]\s+|\s+·\s+/u;

export const MAX_DAYS = 7;
export const MAX_SESSIONS = 40;
const MAX_VALUE = 80;
const MAX_TITLE = 120;
const MAX_TEXT = 280;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

const isList = (n: Node) => n.type === 'bulletList' || n.type === 'orderedList';

/** The text lines of one block: a paragraph split at hard breaks, or every item of a list. */
function linesOf(node: Node): string[] {
  const lines: string[] = [''];
  const walk = (n: Node) => {
    if (n.type === 'hardBreak') {
      lines.push('');
      return;
    }
    if (typeof n.text === 'string') lines[lines.length - 1] += n.text;
    if (!Array.isArray(n.content)) return;
    for (const child of n.content) {
      if (!isNode(child)) continue;
      if (child.type === 'listItem' || (n.type === 'listItem' && child.type === 'paragraph')) {
        if (lines[lines.length - 1]!.trim()) lines.push('');
        walk(child);
        lines.push('');
      } else {
        walk(child);
      }
    }
  };
  walk(node);
  return lines.map(clean).filter(Boolean);
}

/** One "Label: value" line with a known label, or null. */
export function parseEventFact(line: string): Fact | null {
  const m = FACT.exec(clean(line));
  if (!m) return null;
  const label = LABELS[m[1]!.toLowerCase().trim()];
  return label ? { label, value: cut(m[2]!, MAX_VALUE) } : null;
}

function isFactParagraph(b: Node): boolean {
  if (b.type !== 'paragraph') return false;
  const lines = linesOf(b);
  return lines.length > 0 && lines.every((l) => parseEventFact(l) !== null);
}

/** The event facts of the home page, in the order written; the first value of a label wins. */
export function toEventFacts(blocks: unknown): Fact[] {
  if (!Array.isArray(blocks)) return [];
  const out: Fact[] = [];
  for (const block of blocks.filter(isNode)) {
    if (!isFactParagraph(block)) continue;
    for (const fact of linesOf(block).map(parseEventFact)) if (fact && !out.some((f) => f.label === fact.label)) out.push(fact);
  }
  return out;
}

/** The blocks without the fact paragraphs the hero already shows. */
export function withoutEventFacts(blocks: unknown[]): unknown[] {
  return blocks.filter((b) => !isNode(b) || !isFactParagraph(b));
}

/** One schedule line read as a session, or null when it does not start with a time. */
export function parseSession(line: string): Session | null {
  const m = SESSION.exec(clean(line));
  if (!m) return null;
  const [title, ...rest] = m[3]!.split(DETAIL).map(clean).filter(Boolean);
  if (!title) return null;
  const time = m[2] ? `${clean(m[1]!)}–${clean(m[2])}` : clean(m[1]!);
  return { time, title: cut(title, MAX_TITLE), detail: rest.length ? cut(rest.join(' · '), MAX_TEXT) : null };
}

/** The schedule page as days of sessions (see the top of this file). [] when no line is a session. */
export function toSchedule(blocks: unknown): Day[] {
  if (!Array.isArray(blocks)) return [];
  const days: Day[] = [{ title: null, sessions: [] }];
  for (const block of blocks.filter(isNode)) {
    if (block.type === 'heading') {
      days.push({ title: cut(linesOf(block).join(' '), MAX_TITLE) || null, sessions: [] });
      continue;
    }
    if (block.type !== 'paragraph' && !isList(block)) continue;
    const day = days[days.length - 1]!;
    for (const line of linesOf(block)) {
      const session = parseSession(line);
      if (session && day.sessions.length < MAX_SESSIONS) day.sessions.push(session);
    }
  }
  return days.filter((d) => d.sessions.length > 0).slice(0, MAX_DAYS);
}

/** The number of moments of a timeline. */
export function sessionCount(days: Day[]): number {
  return days.reduce((n, d) => n + d.sessions.length, 0);
}

/** "Name — role" / "Name, role" / "Name: role" as a member of the party, for a party page written as a list. */
function splitMember(line: string): Member {
  const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s|,\s)\s*(.+)$/u.exec(line);
  return m ? { name: cut(m[1]!, MAX_TITLE), role: cut(m[2]!, MAX_TEXT), photo: null } : { name: cut(line, MAX_TITLE), role: null, photo: null };
}

/** The party page as cards (see the top of this file), at most `limit`. */
export function toParty(blocks: unknown, limit = 12): Member[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const out: Member[] = [];
  if (nodes.some((b) => b.type === 'heading')) {
    let current: Member | null = null;
    for (const block of nodes) {
      if (block.type === 'heading') {
        const name = cut(linesOf(block).join(' '), MAX_TITLE);
        current = name ? { name, role: null, photo: null } : null;
        if (current) out.push(current);
      } else if (current && !current.photo && block.type === 'image' && isNode(block.attrs)) {
        const attrs = block.attrs as { src?: unknown; alt?: unknown };
        const src = typeof attrs.src === 'string' ? attrs.src.trim() : '';
        if (src) current.photo = { src, alt: typeof attrs.alt === 'string' ? clean(attrs.alt) : '' };
      } else if (current && !current.role && block.type === 'paragraph') {
        const text = linesOf(block)[0];
        if (text) current.role = cut(text, MAX_TEXT);
      }
    }
  } else {
    for (const block of nodes) if (isList(block)) out.push(...linesOf(block).map(splitMember));
  }
  return out.slice(0, limit);
}
