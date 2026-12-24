// Reads the owner's normal pages as the parts of a nonprofit site (Kindred). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   impact page   -> figures ("Our impact"): every line (list item or paragraph line) that starts or ends with
//                    a number: "12,400 meals served", "38 — villages reached", "Volunteers: 1,200", "92% of
//                    every gift goes to the work". Other lines are left out.
//   programs page -> programme cards ("Our work"): every heading starts a programme, the first text under it is
//                    its line. A page without headings: every list item "Clean water — Wells in 12 villages".
//   donate page   -> gift amounts ("Ways to give"): list items that start with an amount: "$25 — School books
//                    for one child". The first button block of the page is the give link (a payment page);
//                    without one the amounts link to the donate page itself. Links get ?amount=<digits>.

export interface Figure {
  /** As the owner wrote it: "12,400", "92%", "$1.2M", "1,200+". */
  value: string;
  label: string;
}

export interface Programme {
  title: string;
  text: string | null;
}

export interface Amount {
  /** As the owner wrote it: "$25", "₹500", "50 €". */
  amount: string;
  text: string | null;
}

export interface GiveLink {
  href: string;
  label: string;
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  attrs?: unknown;
}

const MAX_TITLE = 120;
const MAX_TEXT = 280;
const MAX_VALUE = 24;
const MAX_LABEL = 60;

// A figure: optional currency, digits (with , . or spaces between groups), then an optional unit.
const FIGURE = String.raw`[$£€¥₹]?\s?\d[\d.,]*(?:\s?(?:%|\+|k\b|m\b|bn\b|million\b|thousand\b|billion\b))?\+?`;
const FIGURE_FIRST = new RegExp(String.raw`^(${FIGURE})\s*(?:[—–-]\s*|:\s*)?(\D.*)$`, 'iu');
const FIGURE_LAST = new RegExp(String.raw`^(.*\D)\s*(?::|[—–-])\s*(${FIGURE})$`, 'iu');
// An amount at the start of a line: "$25", "₹500", "50 €", "25 USD".
const AMOUNT = /^([$£€¥₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$£€¥₹]|(?:usd|eur|gbp|inr|aud|cad)\b))\s*(?:(?:[—–-]|:)\s*)?(.*)$/iu;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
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

const isList = (n: Node) => n.type === 'bulletList' || n.type === 'orderedList';

/** One line read as a figure ("12,400 meals served" -> { value: "12,400", label: "meals served" }), or null. */
export function parseFigure(line: string): Figure | null {
  const s = clean(line);
  const first = FIGURE_FIRST.exec(s);
  if (first) {
    const label = clean(first[2]!);
    return label ? { value: first[1]!.replace(/\s+/g, ' ').slice(0, MAX_VALUE), label: cut(label, MAX_TEXT) } : null;
  }
  const last = FIGURE_LAST.exec(s);
  if (last) {
    const label = clean(last[1]!);
    return label ? { value: last[2]!.replace(/\s+/g, ' ').slice(0, MAX_VALUE), label: cut(label, MAX_TEXT) } : null;
  }
  return null;
}

/** The impact page as figures (see the top of this file), at most `limit`. */
export function toImpact(blocks: unknown, limit = 4): Figure[] {
  if (!Array.isArray(blocks)) return [];
  const out: Figure[] = [];
  for (const block of blocks.filter(isNode)) {
    if (block.type !== 'paragraph' && !isList(block)) continue;
    for (const line of linesOf(block)) {
      const figure = parseFigure(line);
      if (figure) out.push(figure);
    }
  }
  return out.slice(0, limit);
}

/** "Name — line" / "Name: line" as a programme, for a programs page written as a list. */
function splitItem(line: string): Programme {
  const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s)\s*(.+)$/u.exec(line);
  return m ? { title: m[1]!.slice(0, MAX_TITLE), text: cut(m[2]!, MAX_TEXT) } : { title: line.slice(0, MAX_TITLE), text: null };
}

/** The programs page as cards (see the top of this file), at most `limit`. */
export function toProgrammes(blocks: unknown, limit = 6): Programme[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const out: Programme[] = [];
  if (nodes.some((b) => b.type === 'heading')) {
    let current: Programme | null = null;
    for (const block of nodes) {
      if (block.type === 'heading') {
        const title = linesOf(block).join(' ').slice(0, MAX_TITLE);
        current = title ? { title, text: null } : null;
        if (current) out.push(current);
      } else if (current && !current.text && (block.type === 'paragraph' || isList(block))) {
        const text = linesOf(block).join(' ');
        if (text) current.text = cut(text, MAX_TEXT);
      }
    }
  } else {
    for (const block of nodes) if (isList(block)) out.push(...linesOf(block).map(splitItem));
  }
  return out.slice(0, limit);
}

/** The gift amounts of the donate page: list items that start with an amount, at most `limit`. */
export function toAmounts(blocks: unknown, limit = 6): Amount[] {
  if (!Array.isArray(blocks)) return [];
  const out: Amount[] = [];
  for (const block of blocks.filter(isNode)) {
    if (!isList(block)) continue;
    for (const line of linesOf(block)) {
      const m = AMOUNT.exec(line);
      if (!m) continue;
      const text = clean(m[2]!);
      out.push({ amount: m[1]!.replace(/\s+/g, ' '), text: text ? cut(text, MAX_TEXT) : null });
    }
  }
  return out.slice(0, limit);
}

/** The first button block of the page (address and label), or null. The theme still passes `href` through sanitizeHref. */
export function firstButton(blocks: unknown): GiveLink | null {
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks.filter(isNode)) {
    if (block.type !== 'button' || !isNode(block.attrs)) continue;
    const attrs = block.attrs as { url?: unknown; label?: unknown };
    const href = typeof attrs.url === 'string' ? attrs.url.trim() : '';
    const label = typeof attrs.label === 'string' ? clean(attrs.label).slice(0, MAX_LABEL) : '';
    if (href && href !== '#') return { href, label: label || 'Donate' };
  }
  return null;
}

/** The whole-number part of an amount, for ?amount=: "$1,250.50" -> "1250"; "" when it has no digits. */
export function amountValue(amount: string): string {
  const m = /\d[\d,.\s]*/u.exec(amount);
  if (!m) return '';
  const whole = m[0].trim().replace(/[.,](\d{1,2})$/u, '').replace(/[^\d]/g, '');
  return whole.replace(/^0+(?=\d)/, '').slice(0, 9);
}

/** The give link for one amount: the address with ?amount=<digits> (no digits: the address as it is). */
export function giveHref(url: string, amount?: string | null): string {
  const value = amount ? amountValue(amount) : '';
  if (!value) return url;
  const [base, hash] = url.split('#', 2) as [string, string | undefined];
  return `${base}${base.includes('?') ? '&' : '?'}amount=${value}${hash !== undefined ? `#${hash}` : ''}`;
}

/** The blocks without the lists of gift amounts that the amount cards already show (a list with any other line stays). */
export function withoutAmounts(blocks: unknown): unknown[] {
  if (!Array.isArray(blocks)) return [];
  return blocks.filter((b) => {
    if (!isNode(b) || !isList(b)) return true;
    const lines = linesOf(b);
    return lines.length === 0 || !lines.every((l) => AMOUNT.test(l));
  });
}
