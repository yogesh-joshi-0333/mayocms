// Reads the owner's normal pages as the parts of an event or conference site (Podium theme). No Mayo
// imports, so tests/unit/free-themes.test.ts can check it without a build.
//
//   home page     -> event facts: lines "Label: value" alone in their paragraph with a known label: Date
//                    (or Dates, When), Time (or Doors, Hours), Venue (or Where, Location, Address), City,
//                    Format ("In person", "Online", "Hybrid"). They show in the front-page hero.
//   schedule page -> the timetable (also `agenda`, `programme`, `program`): every heading starts a day (or
//                    a track), every line (paragraph line or list item) that starts with a time is a
//                    session: "09:00 Doors open", "9:30 am — Opening keynote — Asha Rao · Main hall",
//                    "11:00–11:45 Building for everyone". Text after the title (" — ", " · ") is its detail.
//                    Lines without a time are left out; a day without sessions is left out.
//   speakers page -> speaker cards: every heading is a name, the first text under it the role ("Head of
//                    Design, Northwind"), the first picture under it the photo. A page without headings:
//                    every list item "Name — role" is one.
//   tickets page  -> ticket cards: every heading starts a ticket ("Early bird (popular)", "Standard (sold
//                    out)"), the first line that is a price ("$149", "€0", "Free", "From £49") its price,
//                    other text its description, list items what it includes. A heading without a price is
//                    not a ticket.
//   sponsors page -> sponsor names: list items, grouped under the heading above them ("Gold", "Partners").

export interface Fact {
  label: string;
  value: string;
}

export interface Session {
  /** "09:00" or "09:00–09:45", as written (a hyphen between two times becomes an en dash). */
  time: string;
  title: string;
  /** Speaker, room or note after the title, joined with " · "; null without. */
  detail: string | null;
}

export interface Day {
  /** The heading above the sessions ("Day 1 · Thursday 13 May"), null for sessions above every heading. */
  title: string | null;
  sessions: Session[];
}

export interface Speaker {
  name: string;
  role: string | null;
  /** The raw picture address as written; the theme passes it through sanitizeHref before use. */
  photo: { src: string; alt: string } | null;
}

export interface Ticket {
  name: string;
  /** As the owner wrote it: "$149", "€0", "Free", "From £49". */
  price: string;
  /** "person", "day"; null when the price has no period. */
  period: string | null;
  description: string | null;
  features: string[];
  featured: boolean;
  soldOut: boolean;
}

export interface SponsorGroup {
  tier: string | null;
  names: string[];
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const LABELS: Record<string, string> = {
  date: 'Date',
  dates: 'Date',
  when: 'Date',
  time: 'Time',
  times: 'Time',
  doors: 'Time',
  hours: 'Time',
  venue: 'Venue',
  where: 'Venue',
  location: 'Venue',
  address: 'Venue',
  city: 'City',
  format: 'Format',
};
const FACT = /^([\p{L} ]{2,20}?)\s*:\s*(.+)$/u;
const CLOCK = String.raw`\d{1,2}(?:[:.]\d{2})?\s?(?:[ap]\.?m\.?)?`;
// A session line: a clock time (with minutes or am/pm), an optional end time, then the title.
const SESSION = new RegExp(String.raw`^(\d{1,2}[:.]\d{2}(?:\s?[ap]\.?m\.?)?|\d{1,2}\s?[ap]\.?m\.?)(?:\s*[–—-]\s*(${CLOCK}))?(?:\s*[—–-]\s*|\s*:\s+|\s+)(\S.*)$`, 'iu');
const DETAIL = /\s+[—–-]\s+|\s+·\s+/u;
// "$149", "19 €", "₹499", "19.99 USD", optionally after "From"; or "Free". Then an optional period.
const PRICE = /^((?:from\s+)?(?:[$£€¥₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$£€¥₹]|usd|eur|gbp|inr|aud|cad)|free))(?:\s*(?:\/|per\b|a\b)\s*(.{1,40}?))?\s*$/iu;
const FEATURED = /\s*(?:\((?:popular|most popular|recommended|best value)\)|★)/iu;
const SOLD_OUT = /\s*\(sold out\)/iu;

export const MAX_DAYS = 7;
export const MAX_SESSIONS = 40;
const MAX_VALUE = 80;
const MAX_TITLE = 120;
const MAX_TEXT = 280;
const MAX_FEATURES = 10;
const MAX_NAMES = 30;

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

/** The number of sessions of a schedule. */
export function sessionCount(days: Day[]): number {
  return days.reduce((n, d) => n + d.sessions.length, 0);
}

/** "Name — role" / "Name, role" / "Name: role" as a speaker, for a speakers page written as a list. */
function splitSpeaker(line: string): Speaker {
  const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s|,\s)\s*(.+)$/u.exec(line);
  return m ? { name: cut(m[1]!, MAX_TITLE), role: cut(m[2]!, MAX_TEXT), photo: null } : { name: cut(line, MAX_TITLE), role: null, photo: null };
}

/** The speakers page as cards (see the top of this file), at most `limit`. */
export function toSpeakers(blocks: unknown, limit = 12): Speaker[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const out: Speaker[] = [];
  if (nodes.some((b) => b.type === 'heading')) {
    let current: Speaker | null = null;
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
    for (const block of nodes) if (isList(block)) out.push(...linesOf(block).map(splitSpeaker));
  }
  return out.slice(0, limit);
}

/** One line read as a price ("$149 / person" -> { price: "$149", period: "person" }), or null. */
export function parseTicketPrice(line: string): { price: string; period: string | null } | null {
  const m = PRICE.exec(clean(line));
  if (!m) return null;
  const price = m[1]!.replace(/^free$/i, 'Free').replace(/^from\b/i, 'From');
  const period = m[2] ? clean(m[2].replace(/\bper\b/gi, '/').replace(/\s*\/\s*/g, ' / ')).replace(/[.;]+$/, '') || null : null;
  return { price, period };
}

/** The tickets page as ticket cards (see the top of this file), at most `limit`. [] when no ticket has a price. */
export function toTickets(blocks: unknown, limit = 4): Ticket[] {
  if (!Array.isArray(blocks)) return [];
  const out: Ticket[] = [];
  let current: (Omit<Ticket, 'price'> & { price: string | null }) | null = null;
  const close = () => {
    if (current?.price) out.push({ ...current, price: current.price });
    current = null;
  };
  for (const block of blocks.filter(isNode)) {
    if (block.type === 'heading') {
      close();
      const raw = linesOf(block).join(' ');
      const name = cut(clean(raw.replace(FEATURED, '').replace(SOLD_OUT, '')), MAX_TITLE);
      current = name ? { name, price: null, period: null, description: null, features: [], featured: FEATURED.test(raw), soldOut: SOLD_OUT.test(raw) } : null;
      continue;
    }
    if (!current) continue;
    const ticket = current as NonNullable<typeof current>;
    if (isList(block)) {
      for (const line of linesOf(block)) if (ticket.features.length < MAX_FEATURES) ticket.features.push(cut(line, MAX_TEXT));
    } else if (block.type === 'paragraph') {
      for (const line of linesOf(block)) {
        const price = ticket.price ? null : parseTicketPrice(line);
        if (price) Object.assign(ticket, price);
        else if (!ticket.description) ticket.description = cut(line, MAX_TEXT);
      }
    }
  }
  close();
  return out.slice(0, limit);
}

/** A ticket name as an address name: "Early bird" -> "early-bird". */
export function ticketSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Where a ticket's button goes: the tickets page (or its first button) with `?ticket=<name>`. */
export function ticketHref(url: string, ticket?: string | null): string {
  const slug = ticket ? ticketSlug(ticket) : '';
  if (!slug) return url;
  const [base, hash] = url.split('#', 2);
  return `${base}${base!.includes('?') ? '&' : '?'}ticket=${slug}${hash ? `#${hash}` : ''}`;
}

/** The first real button of a page ({ href, label }), or null. */
export function firstButton(blocks: unknown): { href: string; label: string } | null {
  if (!Array.isArray(blocks)) return null;
  for (const b of blocks.filter(isNode)) {
    if (b.type !== 'button' || !isNode(b.attrs)) continue;
    const attrs = b.attrs as { url?: unknown; label?: unknown };
    const href = typeof attrs.url === 'string' ? attrs.url.trim() : '';
    if (href && href !== '#') return { href, label: typeof attrs.label === 'string' ? clean(attrs.label) : '' };
  }
  return null;
}

/** The sponsors page as names grouped by the heading above them (see the top of this file). */
export function toSponsors(blocks: unknown): SponsorGroup[] {
  if (!Array.isArray(blocks)) return [];
  const groups: SponsorGroup[] = [{ tier: null, names: [] }];
  let total = 0;
  for (const block of blocks.filter(isNode)) {
    if (block.type === 'heading') groups.push({ tier: cut(linesOf(block).join(' '), MAX_TITLE) || null, names: [] });
    else if (isList(block)) {
      for (const name of linesOf(block)) {
        if (total >= MAX_NAMES || name.length > MAX_TITLE) continue;
        groups[groups.length - 1]!.names.push(name);
        total++;
      }
    }
  }
  return groups.filter((g) => g.names.length > 0);
}
