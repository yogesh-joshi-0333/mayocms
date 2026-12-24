// Reads the owner's normal pages as the parts of a resume (Vita). No imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   experience page  -> timeline entries: every heading starts one. "Role — Organisation" (also " – ",
//   education page      " - ", " | ", " @ " or " at ") splits into role and organisation. The first short
//                       line under it with a year, "now" or "present" is the period ("2021 – now ·
//                       Berlin"); the first other paragraph is the summary; list items are the points.
//   skills page      -> skill groups: every heading starts a group, its list items (or a line split at
//                       commas) are the skills. Skills before the first heading form a group without a name.
//   contact page     -> contact links: every link with a mailto:, tel:, https: or http: address.

export interface Entry {
  title: string;
  org: string | null;
  period: string | null;
  text: string | null;
  points: string[];
}

export interface SkillGroup {
  name: string | null;
  skills: string[];
}

export interface ContactLink {
  kind: 'email' | 'phone' | 'web';
  label: string;
  href: string;
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  marks?: unknown;
  attrs?: unknown;
}

const MAX_TITLE = 120;
const MAX_TEXT = 400;
const MAX_POINT = 200;
const MAX_POINTS = 8;
const MAX_PERIOD = 80;
const MAX_SKILL = 60;
const MAX_SKILLS = 40;
const MAX_LINKS = 8;

// "Role — Organisation": the first of these separators splits the heading.
const SPLIT = /\s+(?:—|–|-|\||@|at)\s+/u;
// A period line: a year (1900-2099) or a word for "until today", in a short line.
const PERIOD = /\b(?:19|20)\d{2}\b|\b(?:now|present|today|current)\b/iu;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function cut(s: string, max: number): string {
  return s.length > max ? s.slice(0, max).trimEnd() : s;
}

function textOf(node: Node): string {
  let out = '';
  const walk = (n: Node) => {
    if (typeof n.text === 'string') out += n.text;
    if (n.type === 'hardBreak') out += ' ';
    if (Array.isArray(n.content)) for (const c of n.content) if (isNode(c)) walk(c);
  };
  walk(node);
  return clean(out);
}

/** The items of a list block, each as one clean line. */
function itemsOf(node: Node): string[] {
  if (!Array.isArray(node.content)) return [];
  return node.content.filter(isNode).map(textOf).filter(Boolean);
}

const isList = (n: Node) => n.type === 'bulletList' || n.type === 'orderedList';

/** "Role — Organisation" as its two parts (org null when the heading has no separator). */
export function splitTitle(heading: string): { title: string; org: string | null } {
  const text = clean(heading);
  const m = SPLIT.exec(text);
  if (!m || m.index === 0) return { title: cut(text, MAX_TITLE), org: null };
  const org = clean(text.slice(m.index + m[0].length));
  return { title: cut(text.slice(0, m.index), MAX_TITLE), org: org ? cut(org, MAX_TITLE) : null };
}

/** True for a short line that reads as a period ("2019 – 2023", "Since March 2021", "Now"). */
export function isPeriod(line: string): boolean {
  const text = clean(line);
  return text.length > 0 && text.length <= MAX_PERIOD && PERIOD.test(text);
}

/** The experience or education page as timeline entries, in the page order. */
export function toEntries(blocks: unknown, limit = 30): Entry[] {
  if (!Array.isArray(blocks)) return [];
  const entries: Entry[] = [];
  let current: Entry | null = null;
  for (const block of blocks) {
    if (!isNode(block)) continue;
    if (block.type === 'heading') {
      const heading = textOf(block);
      if (!heading) {
        current = null;
        continue;
      }
      if (entries.length >= limit) break;
      current = { ...splitTitle(heading), period: null, text: null, points: [] };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    if (block.type === 'paragraph') {
      const line = textOf(block);
      if (!line) continue;
      if (!current.period && !current.text && current.points.length === 0 && isPeriod(line)) current.period = line;
      else if (!current.text) current.text = cut(line, MAX_TEXT);
    } else if (isList(block)) {
      for (const item of itemsOf(block)) if (current.points.length < MAX_POINTS) current.points.push(cut(item, MAX_POINT));
    }
  }
  return entries;
}

/** The skills page as groups of short skill names (no empty groups, no repeats within a group). */
export function toSkillGroups(blocks: unknown, limit = 12): SkillGroup[] {
  if (!Array.isArray(blocks)) return [];
  const groups: SkillGroup[] = [];
  let current: SkillGroup | null = null;
  const add = (raw: string) => {
    const skill = clean(raw).replace(/[.;]+$/u, '');
    if (!skill || skill.length > MAX_SKILL) return;
    if (!current) {
      current = { name: null, skills: [] };
      groups.push(current);
    }
    if (current.skills.length >= MAX_SKILLS) return;
    if (current.skills.some((s) => s.toLowerCase() === skill.toLowerCase())) return;
    current.skills.push(skill);
  };
  for (const block of blocks) {
    if (!isNode(block)) continue;
    if (block.type === 'heading') {
      const name = textOf(block);
      current = name ? { name: cut(name, MAX_TITLE), skills: [] } : null;
      if (current) groups.push(current);
      continue;
    }
    if (isList(block)) {
      for (const item of itemsOf(block)) add(item);
    } else if (block.type === 'paragraph') {
      const line = textOf(block);
      // Only a line of several comma-separated names is a skill list; a sentence stays out.
      if (line.includes(',')) for (const part of line.split(/[,;]/u)) add(part);
    }
  }
  return groups.filter((g) => g.skills.length > 0).slice(0, limit);
}

/** A link address as a safe contact link, or null (other schemes, spaces, or a malformed address). */
export function toContactLink(href: string, text: string): ContactLink | null {
  const raw = href.trim();
  if (!raw || /[\s<>"'`\\]/u.test(raw)) return null;
  let kind: ContactLink['kind'];
  let fallback: string;
  if (/^mailto:[^@/?#]+@[^@/?#]+\.[^@/?#]+(?:\?.*)?$/iu.test(raw)) {
    kind = 'email';
    fallback = raw.slice(7).split('?')[0]!;
  } else if (/^tel:\+?[\d().-]{6,20}$/iu.test(raw)) {
    kind = 'phone';
    fallback = raw.slice(4);
  } else if (/^https?:\/\/[^/?#]+/iu.test(raw)) {
    kind = 'web';
    try {
      const url = new URL(raw);
      fallback = url.host.replace(/^www\./u, '') + (url.pathname === '/' ? '' : url.pathname.replace(/\/$/u, ''));
    } catch {
      return null;
    }
  } else {
    return null;
  }
  const label = cut(clean(text) || fallback, MAX_TITLE);
  return { kind, label, href: raw };
}

/** Every contact link of the contact page, in the page order, without repeats. */
export function contactLinksOf(blocks: unknown, limit = MAX_LINKS): ContactLink[] {
  if (!Array.isArray(blocks)) return [];
  const links: ContactLink[] = [];
  const walk = (n: Node) => {
    if (links.length >= limit) return;
    if (typeof n.text === 'string' && Array.isArray(n.marks)) {
      for (const mark of n.marks) {
        if (!isNode(mark) || mark.type !== 'link' || !isNode(mark.attrs)) continue;
        const href = (mark.attrs as { href?: unknown }).href;
        if (typeof href !== 'string') continue;
        const link = toContactLink(href, n.text);
        if (link && !links.some((l) => l.href === link.href)) links.push(link);
      }
    }
    if (Array.isArray(n.content)) for (const c of n.content) if (isNode(c)) walk(c);
  };
  for (const block of blocks) if (isNode(block)) walk(block);
  return links;
}
