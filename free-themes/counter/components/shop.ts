// Reads a normal post as a product (Counter shop theme). No imports, so tests/unit/free-themes.test.ts
// can check it without a build.
//
//   A product is a post in the category `shop` (or `products`). Inside the post:
//   - price:  the first line that is a price, alone on its line: "$24", "24 €", "₹499", "19.99 USD",
//             "From £9", "Free"; an old price after it marks a sale: "$18 (was $24)", "$18 was $24".
//   - buy:    the first button block (a payment link, a marketplace page, a form). Without one the theme
//             sends the visitor to the `order` page (or `contact`) with the product in the address.
//   - promises page -> short lines for the "Why shop with us" row: list items ("Free delivery — Over $50").

export interface Price {
  /** As the owner wrote it: "$24", "From £9", "Free". */
  price: string;
  /** The old price of a sale ("$24"), null when there is none. */
  was: string | null;
}

export interface Product extends Price {
  /** The first button block of the post: its address and label, or null. */
  buy: { href: string; label: string } | null;
}

export interface Promise_ {
  title: string;
  text: string | null;
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

/** Category slugs that make a post a product. */
export const SHOP_CATEGORIES = ['shop', 'products'];
/** Tag slug that marks a product as sold out. */
export const SOLD_OUT_TAG = 'sold-out';

const AMOUNT = String.raw`(?:from\s+)?(?:[$£€¥₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$£€¥₹]|usd|eur|gbp|inr|aud|cad)|free)`;
const PRICE = new RegExp(String.raw`^(${AMOUNT})(?:\s*\(?\s*was\s+(${AMOUNT})\s*\)?)?\s*$`, 'iu');
const MAX_LABEL = 40;
const MAX_TITLE = 80;
const MAX_TEXT = 160;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function tidy(amount: string): string {
  return amount.replace(/^free$/i, 'Free').replace(/^from\b/i, 'From');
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
      if (child.type === 'listItem') lines.push('');
      walk(child);
      if (child.type === 'listItem') lines.push('');
    }
  };
  walk(node);
  return lines.map(clean).filter(Boolean);
}

/** One line read as a price ("$18 (was $24)" -> { price: "$18", was: "$24" }), or null. */
export function parsePrice(line: string): Price | null {
  const m = PRICE.exec(clean(line));
  if (!m) return null;
  return { price: tidy(m[1]!), was: m[2] ? tidy(m[2]) : null };
}

/** True when one of the post's category slugs is a shop category. */
export function isProduct(categorySlugs: string[]): boolean {
  return categorySlugs.some((s) => SHOP_CATEGORIES.includes(s));
}

/** The product facts of a post's blocks (see the top of this file); null when it has no price. */
export function toProduct(blocks: unknown): Product | null {
  if (!Array.isArray(blocks)) return null;
  let price: Price | null = null;
  let buy: Product['buy'] = null;
  for (const block of blocks.filter(isNode)) {
    if (!price && block.type === 'paragraph') {
      for (const line of linesOf(block)) {
        price = parsePrice(line);
        if (price) break;
      }
    }
    if (!buy && block.type === 'button' && isNode(block.attrs)) {
      const attrs = block.attrs as { url?: unknown; label?: unknown };
      const href = typeof attrs.url === 'string' ? attrs.url.trim() : '';
      const label = typeof attrs.label === 'string' ? clean(attrs.label).slice(0, MAX_LABEL) : '';
      if (href && href !== '#') buy = { href, label: label || 'Buy now' };
    }
  }
  return price ? { ...price, buy } : null;
}

/** The blocks without the price paragraph line and the buy button that the product box already shows. */
export function withoutProductParts(blocks: unknown[], product: Product | null): unknown[] {
  if (!product) return blocks;
  let priceGone = false;
  let buyGone = !product.buy;
  return blocks.filter((b) => {
    if (!isNode(b)) return true;
    if (!priceGone && b.type === 'paragraph') {
      const lines = linesOf(b);
      if (lines.length === 1 && parsePrice(lines[0]!)) {
        priceGone = true;
        return false;
      }
    }
    if (!buyGone && b.type === 'button' && isNode(b.attrs) && (b.attrs as { url?: unknown }).url === product.buy!.href) {
      buyGone = true;
      return false;
    }
    return true;
  });
}

/** The promises page as short lines: list items "Free delivery — Over $50" (at most `limit`). */
export function toPromises(blocks: unknown, limit = 4): Promise_[] {
  if (!Array.isArray(blocks)) return [];
  const out: Promise_[] = [];
  for (const block of blocks.filter(isNode)) {
    if (block.type !== 'bulletList' && block.type !== 'orderedList') continue;
    for (const line of linesOf(block)) {
      const m = /^(.+?)\s*(?:\s[—–-]\s|[—–]|:\s)\s*(.+)$/u.exec(line);
      out.push(m ? { title: m[1]!.slice(0, MAX_TITLE), text: m[2]!.slice(0, MAX_TEXT) } : { title: line.slice(0, MAX_TITLE), text: null });
    }
  }
  return out.slice(0, limit);
}

/** Where a product without its own buy button sends the visitor: the order page with the product named. */
export function orderHref(pageUrl: string, productSlug: string): string {
  return `${pageUrl}?product=${encodeURIComponent(productSlug)}`;
}
