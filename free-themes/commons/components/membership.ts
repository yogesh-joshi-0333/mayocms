// Reads the owner's normal pages as the parts of a membership site (Commons). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   perks page      -> perk cards ("What members get"): every heading starts a perk, the first text under it
//                      is its line. A page without headings: every list item "Monthly calls — Live with the team".
//   membership page -> plan cards: every heading starts a plan ("Supporter (popular)" marks the plan to point
//                      out), the first line that is a price ("$5 / month", "€50 a year", "Free") is its price,
//                      other text its description, list items what it includes. A heading without a price (an
//                      intro or a questions part) is not a plan.
//   join links      -> the join page with ?plan=<plan address name>, so a join form can read the chosen plan.

export interface Perk {
  title: string;
  text: string | null;
}

export interface Plan {
  name: string;
  /** As the owner wrote it: "$19", "€0", "Free", "From £9". */
  price: string;
  /** "month", "year", "user / month"; null when the price has no period. */
  period: string | null;
  description: string | null;
  features: string[];
  featured: boolean;
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
}

const MAX_TITLE = 120;
const MAX_TEXT = 280;
const MAX_PLAN_FEATURES = 10;
const MAX_FEATURE_LINE = 140;

// "$19", "19 €", "₹499", "19.99 USD", optionally after "From"; or "Free". Then an optional period after
// "/", "per" or "a": "/ month", "per user per month", "a year".
const PRICE = /^((?:from\s+)?(?:[$£€¥₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$£€¥₹]|usd|eur|gbp|inr|aud|cad)|free))(?:\s*(?:\/|per\b|a\b)\s*(.{1,40}?))?\s*$/iu;
const FEATURED = /\s*(?:\((?:popular|most popular|recommended|best value)\)|★)\s*$/iu;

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

/** "Name — line" / "Name: line" as a perk, for a perks page written as a list. */
function splitItem(line: string): Perk {
  const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s)\s*(.+)$/u.exec(line);
  return m ? { title: m[1]!.slice(0, MAX_TITLE), text: cut(m[2]!, MAX_TEXT) } : { title: line.slice(0, MAX_TITLE), text: null };
}

/** The perks page as cards (see the top of this file), at most `limit`. */
export function toPerks(blocks: unknown, limit = 9): Perk[] {
  if (!Array.isArray(blocks)) return [];
  const nodes = blocks.filter(isNode);
  const out: Perk[] = [];
  if (nodes.some((b) => b.type === 'heading')) {
    let current: Perk | null = null;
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

/** One line read as a price ("$19 / month" -> { price: "$19", period: "month" }), or null. */
export function parsePrice(line: string): { price: string; period: string | null } | null {
  const m = PRICE.exec(clean(line));
  if (!m) return null;
  const price = m[1]!.replace(/^free$/i, 'Free').replace(/^from\b/i, 'From');
  const period = m[2] ? clean(m[2].replace(/\bper\b/gi, '/').replace(/\s*\/\s*/g, ' / ')).replace(/[.;]+$/, '') || null : null;
  return { price, period };
}

/** The membership page as plan cards (see the top of this file), at most `limit`. [] when no plan has a price. */
export function toPlans(blocks: unknown, limit = 4): Plan[] {
  if (!Array.isArray(blocks)) return [];
  const out: Plan[] = [];
  let current: (Omit<Plan, 'price' | 'period'> & { price: string | null; period: string | null }) | null = null;
  const close = () => {
    if (current?.price) out.push({ ...current, price: current.price });
    current = null;
  };
  for (const block of blocks.filter(isNode)) {
    if (block.type === 'heading') {
      close();
      const raw = linesOf(block).join(' ');
      const name = raw.replace(FEATURED, '').slice(0, MAX_TITLE);
      current = name ? { name, price: null, period: null, description: null, features: [], featured: FEATURED.test(raw) } : null;
      continue;
    }
    if (!current) continue;
    const plan = current as NonNullable<typeof current>;
    if (isList(block)) {
      for (const line of linesOf(block)) if (plan.features.length < MAX_PLAN_FEATURES) plan.features.push(cut(line, MAX_FEATURE_LINE));
    } else if (block.type === 'paragraph') {
      for (const line of linesOf(block)) {
        const price = plan.price ? null : parsePrice(line);
        if (price) Object.assign(plan, price);
        else if (!plan.description) plan.description = cut(line, MAX_TEXT);
      }
    }
  }
  close();
  return out.slice(0, limit);
}

/** A plan name as an address name: "Supporter plus" -> "supporter-plus" (letters and digits only). */
export function planSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** The join link for one plan: the join page address with ?plan=<slug> (no plan: the page as it is). */
export function joinHref(joinUrl: string, plan?: string | null): string {
  const slug = plan ? planSlug(plan) : '';
  if (!slug) return joinUrl;
  return `${joinUrl}${joinUrl.includes('?') ? '&' : '?'}plan=${slug}`;
}
