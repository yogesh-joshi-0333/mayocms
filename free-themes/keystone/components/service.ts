// Reads the owner's normal pages as the parts of a local service site (Keystone). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   contact page   -> the phone number for the "Call" buttons: the first `tel:` link, or else the first
//                     line that looks like a phone number ("Call us on +44 20 7946 0958").
//   services page  -> service cards: every heading starts a service, the text under it is its line.
//                     A page without headings: every list item "Boiler repair — Same-day visits" is one.
//   areas page     -> the "Areas we cover" list: the items of its lists, or a line split at commas.
//   mayo-faq data  -> "Common questions" (question and answer strings).

export interface Phone {
  /** As the owner wrote it, for the button text. */
  label: string;
  /** `tel:` plus the digits (and a leading +) only. */
  href: string;
}

export interface Service {
  title: string;
  text: string | null;
}

export interface Question {
  question: string;
  answer: string;
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  marks?: unknown;
}

const MAX_TITLE = 120;
const MAX_TEXT = 280;
const MAX_AREA = 60;

// A run of digits with spaces, dots, dashes, slashes or brackets between them, optionally after a "+".
const PHONE = /(?:\+|\b)\d[\d\s().\/-]{4,}\d\b/u;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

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

/** A phone number as a safe `tel:` link, or null when it does not hold 6 to 15 digits. */
export function toPhone(raw: string): Phone | null {
  const label = clean(raw.replace(/^tel:/i, ''));
  const digits = label.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return { label, href: `tel:${label.trim().startsWith('+') ? '+' : ''}${digits}` };
}

/** The phone number of the contact page: its first `tel:` link, or the first phone-like text. */
export function phoneOf(blocks: unknown): Phone | null {
  if (!Array.isArray(blocks)) return null;
  let found: Phone | null = null;
  let text: Phone | null = null;
  const walk = (n: unknown) => {
    if (found || !isNode(n)) return;
    if (typeof n.text === 'string') {
      const link = Array.isArray(n.marks)
        ? n.marks.find((m) => isNode(m) && m.type === 'link' && typeof (m as { attrs?: { href?: unknown } }).attrs?.href === 'string')
        : undefined;
      const href = link ? String((link as { attrs: { href: string } }).attrs.href) : '';
      if (/^tel:/i.test(href)) {
        const phone = toPhone(href);
        if (phone) {
          // Show what the owner wrote when the link text is the number itself.
          found = PHONE.test(n.text) ? { ...phone, label: clean(n.text.match(PHONE)![0]) } : phone;
          return;
        }
      }
      if (!text) {
        const m = PHONE.exec(n.text);
        if (m) text = toPhone(m[0]);
      }
    }
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  blocks.forEach(walk);
  return found ?? text;
}

/** "Name — line" / "Name: line" as a service, for a services page written as a list. */
function splitItem(line: string): Service {
  const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s)\s*(.+)$/u.exec(line);
  return m ? { title: m[1]!.slice(0, MAX_TITLE), text: m[2]!.slice(0, MAX_TEXT) } : { title: line.slice(0, MAX_TITLE), text: null };
}

/** The services page as cards (see the top of this file), at most `limit`. */
export function toServices(blocks: unknown, limit = 9): Service[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const out: Service[] = [];
  if (nodes.some((b) => b.type === 'heading')) {
    let current: Service | null = null;
    for (const block of nodes) {
      if (block.type === 'heading') {
        const title = linesOf(block).join(' ').slice(0, MAX_TITLE);
        current = title ? { title, text: null } : null;
        if (current) out.push(current);
      } else if (current && !current.text && ['paragraph', 'bulletList', 'orderedList'].includes(String(block.type))) {
        const text = linesOf(block).join(' ');
        if (text) current.text = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text;
      }
    }
  } else {
    for (const block of nodes) {
      if (block.type === 'bulletList' || block.type === 'orderedList') out.push(...linesOf(block).map(splitItem));
    }
  }
  return out.slice(0, limit);
}

/** The areas page as a list of place names: list items, or else lines split at commas. */
export function toAreas(blocks: unknown, limit = 30): string[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const lists = nodes.filter((b) => b.type === 'bulletList' || b.type === 'orderedList');
  const raw = lists.length
    ? lists.flatMap(linesOf)
    : nodes.filter((b) => b.type === 'paragraph').flatMap(linesOf).filter((l) => l.includes(',')).flatMap((l) => l.split(','));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const name = clean(item).replace(/[.;]+$/, '');
    const key = name.toLowerCase();
    if (!name || name.length > MAX_AREA || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= limit) break;
  }
  return out;
}

/** Questions from the free FAQ and Testimonials plugin (`mayo-faq`); anything else is ignored. */
export function toQuestions(data: unknown, limit = 4): Question[] {
  if (!Array.isArray(data)) return [];
  const out: Question[] = [];
  for (const item of data) {
    if (!isNode(item)) continue;
    const { question, answer } = item as Record<string, unknown>;
    if (typeof question !== 'string' || !question.trim() || typeof answer !== 'string' || !answer.trim()) continue;
    out.push({ question: question.trim(), answer: answer.trim() });
    if (out.length >= limit) break;
  }
  return out;
}
