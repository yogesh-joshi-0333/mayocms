// Reads the `menu` page of an Ember site as a food menu. No imports, so tests/unit/free-themes.test.ts can
// check it without a build.
//
// The owner writes the menu as a normal page in the editor:
//   ## Starters                          (a heading starts a section)
//   Served until 3 pm.                   (text before the first dish is the section note)
//   Lentil soup — 6.50                   (a line ending in a price is a dish)
//   Red lentils, cumin, lemon.           (the next line without a price is its description)
//   Flatbread ... 4                      (dots, a dash, a | or a tab separate the name and the price)
// Lines can be paragraphs, list items or lines of one paragraph split with Shift+Enter.

export interface Dish {
  name: string;
  price: string;
  description: string | null;
}

export interface MenuSection {
  title: string | null;
  note: string | null;
  dishes: Dish[];
}

interface Node {
  type?: unknown;
  text?: unknown;
  content?: unknown;
}

const MAX_NAME = 120;
const MAX_TEXT = 400;

// "<name> <separator> <price>". The separator is two or more dots (or …), an en or em dash, " - ", " | "
// or a tab; the price holds a digit and may carry a short currency mark before or after it
// ("12", "12.50", "₹350", "$9", "9 €", "1,200 Ft").
const DISH = /^(.+?)\s*(?:[.…]{2,}|…|\s[—–-]\s|[—–]|\s\|\s|\t)\s*((?:[^\s\d.,]{1,3}\s?)?\d[\d.,]*(?:\s?[^\s\d.,]{1,3})?)$/u;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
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
    if (Array.isArray(n.content)) {
      for (const child of n.content) {
        if (!isNode(child)) continue;
        // Every list item (and every paragraph inside one) is a line of its own.
        if (child.type === 'listItem' || (n.type === 'listItem' && child.type === 'paragraph')) {
          if (lines[lines.length - 1]!.trim()) lines.push('');
          walk(child);
          lines.push('');
        } else {
          walk(child);
        }
      }
    }
  };
  walk(node);
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** One menu line as a dish, or null when it has no price. */
export function parseDish(line: string): { name: string; price: string } | null {
  const m = DISH.exec(line.trim());
  if (!m) return null;
  const name = m[1]!.replace(/[\s.…—–|-]+$/u, '').trim();
  if (!name || name.length > MAX_NAME) return null;
  return { name, price: m[2]!.trim() };
}

/**
 * The menu page's blocks as sections of dishes. Returns [] when no line has a price: the theme then shows
 * the page as written. Pictures, tables and other blocks are left out of a parsed menu.
 */
export function toMenu(blocks: unknown): MenuSection[] {
  if (!Array.isArray(blocks)) return [];
  const sections: MenuSection[] = [];
  let current: MenuSection = { title: null, note: null, dishes: [] };
  let last: Dish | null = null;
  const push = () => {
    if (current.title || current.note || current.dishes.length) sections.push(current);
  };
  for (const block of blocks) {
    if (!isNode(block)) continue;
    if (block.type === 'heading') {
      push();
      current = { title: linesOf(block).join(' ').slice(0, MAX_NAME) || null, note: null, dishes: [] };
      last = null;
      continue;
    }
    if (!['paragraph', 'bulletList', 'orderedList', 'blockquote'].includes(String(block.type))) continue;
    for (const line of linesOf(block)) {
      const dish = parseDish(line);
      if (dish) {
        last = { ...dish, description: null };
        current.dishes.push(last);
      } else if (last) {
        const text = line.slice(0, MAX_TEXT);
        last.description = last.description ? `${last.description} ${text}`.slice(0, MAX_TEXT) : text;
      } else {
        current.note = (current.note ? `${current.note} ${line}` : line).slice(0, MAX_TEXT);
      }
    }
  }
  push();
  return sections.some((s) => s.dishes.length > 0) ? sections : [];
}

/** The first `n` dishes of the menu (all sections), for "From the menu" on the front page. */
export function firstDishes(menu: MenuSection[], n: number): Dish[] {
  return menu.flatMap((s) => s.dishes).slice(0, n);
}
