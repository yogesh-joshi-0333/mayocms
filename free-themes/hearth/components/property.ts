// Reads a normal post as a property listing (Hearth real estate theme). No Mayo imports, so
// tests/unit/free-themes.test.ts can check it without a build.
//
//   A listing is a post in the category `listings` (or `properties`, `homes`). Inside the post:
//   - facts:   lines "Label: value" with a known label, alone in their paragraph (one per line or one per
//              paragraph): Price (or Rent, Asking price), Status, Type, Beds (or Bedrooms), Baths (or
//              Bathrooms), Area (or Size, Floor area), Plot (or Land), Location (or Address,
//              Neighbourhood), Year built (or Built), Parking, Available. A price is an amount with an
//              optional period ("$1,800 / month", "₹85,00,000", "From £350,000") or "On request" / "POA";
//              a reduced price carries the old one: "Price: $420,000 (was $450,000)".
//   - viewing: the first button block (a booking link, a form). Without one the theme sends the visitor
//              to the `viewing` page (or `contact`) with the listing in the address.
//   A listing is "sold" (or let) when its Status says Sold, Let or Rented, or when it has the tag `sold`.

export interface Fact {
  label: string;
  value: string;
}

export interface ListingPrice {
  price: string;
  /** The old price of a reduced listing, else null. */
  was: string | null;
}

export interface Listing {
  /** Facts other than price and status, in the order written ("Beds", "3"). */
  facts: Fact[];
  price: ListingPrice | null;
  /** The Status fact as written ("For sale", "Under offer"), or null. */
  status: string | null;
  viewing: { href: string; label: string } | null;
}

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

/** Category slugs that make a post a listing. */
export const LISTING_CATEGORIES = ['listings', 'properties', 'homes'];

/** Known fact labels (lower case) and how the theme shows them. */
const LABELS: Record<string, string> = {
  price: 'Price',
  'asking price': 'Price',
  rent: 'Price',
  status: 'Status',
  type: 'Type',
  'property type': 'Type',
  beds: 'Beds',
  bedrooms: 'Beds',
  baths: 'Baths',
  bathrooms: 'Baths',
  area: 'Area',
  size: 'Area',
  'floor area': 'Area',
  plot: 'Plot',
  land: 'Plot',
  location: 'Location',
  address: 'Location',
  neighbourhood: 'Location',
  neighborhood: 'Location',
  'year built': 'Built',
  built: 'Built',
  parking: 'Parking',
  available: 'Available',
};
const AMOUNT = String.raw`(?:from\s+)?(?:[$£€¥₹]\s?\d[\d.,]*\s?[km]?|\d[\d.,]*\s?(?:[$£€¥₹]|usd|eur|gbp|inr|aud|cad|aed|lakh|crore|cr))`;
const PERIOD = String.raw`(?:\s*(?:\/|per|a)\s*(?:month|mo|week|wk|year|yr|night)|\s*pcm)?`;
const PRICE = new RegExp(String.raw`^(${AMOUNT}${PERIOD}|on request|price on request|poa)(?:\s*\(?\s*was\s+(${AMOUNT}${PERIOD})\s*\)?)?$`, 'iu');
const FACT = /^([\p{L} ]{2,20}?)\s*:\s*(.+)$/u;
const GONE = /^(sold|let|rented|sold stc|let agreed)$/i;
const MAX_VALUE = 60;
const MAX_LABEL = 40;

function isNode(v: unknown): v is Node {
  return !!v && typeof v === 'object';
}

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function tidy(amount: string): string {
  const a = clean(amount);
  if (/^(on request|price on request|poa)$/i.test(a)) return 'Price on request';
  return a.replace(/^from\b/i, 'From');
}

function textOf(n: Node): string {
  if (typeof n.text === 'string') return n.text;
  return Array.isArray(n.content) ? n.content.filter(isNode).map(textOf).join('') : '';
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

/** A price value ("$420,000 (was $450,000)", "$1,800 / month", "POA"), or null. */
export function parseListingPrice(value: string): ListingPrice | null {
  const m = PRICE.exec(clean(value));
  return m ? { price: tidy(m[1]!), was: m[2] ? tidy(m[2]) : null } : null;
}

/** One "Label: value" line with a known label, or null. */
export function parseFact(line: string): Fact | null {
  const m = FACT.exec(clean(line));
  if (!m) return null;
  const label = LABELS[m[1]!.toLowerCase().trim()];
  if (!label || (label === 'Price' && !parseListingPrice(m[2]!))) return null;
  return { label, value: m[2]!.slice(0, MAX_VALUE) };
}

/** True for a paragraph whose every line is a fact (the listing box shows those, so the body hides them). */
function isFactParagraph(b: Node): boolean {
  if (b.type !== 'paragraph') return false;
  const lines = linesOf(b);
  return lines.length > 0 && lines.every((l) => parseFact(l) !== null);
}

/** True when one of the post's category slugs is a listing category. */
export function isListing(categorySlugs: string[]): boolean {
  return categorySlugs.some((s) => LISTING_CATEGORIES.includes(s));
}

/** True when a listing is no longer on the market: Status Sold / Let / Rented, or the tag `sold`. */
export function isGone(listing: Pick<Listing, 'status'>, tagSlugs: string[] = []): boolean {
  return (listing.status !== null && GONE.test(clean(listing.status))) || tagSlugs.includes('sold');
}

/** The listing facts of a post's blocks (see the top of this file). */
export function toListing(blocks: unknown): Listing {
  const listing: Listing = { facts: [], price: null, status: null, viewing: null };
  if (!Array.isArray(blocks)) return listing;
  const seen = new Set<string>();
  for (const block of blocks.filter(isNode)) {
    if (isFactParagraph(block)) {
      for (const fact of linesOf(block).map(parseFact)) {
        if (!fact || seen.has(fact.label)) continue;
        if (fact.label === 'Price') listing.price = parseListingPrice(fact.value);
        else if (fact.label === 'Status') listing.status = fact.value;
        else listing.facts.push(fact);
        seen.add(fact.label);
      }
    }
    if (!listing.viewing && block.type === 'button' && isNode(block.attrs)) {
      const attrs = block.attrs as { url?: unknown; label?: unknown };
      const href = typeof attrs.url === 'string' ? attrs.url.trim() : '';
      const label = typeof attrs.label === 'string' ? clean(attrs.label).slice(0, MAX_LABEL) : '';
      if (href && href !== '#') listing.viewing = { href, label: label || 'Book a viewing' };
    }
  }
  return listing;
}

/** The short line of a card: "3 beds · 2 baths · 1,450 sq ft" (only the facts the listing has). */
export function keyFacts(listing: Pick<Listing, 'facts'>): string[] {
  const get = (label: string) => listing.facts.find((f) => f.label === label)?.value;
  const out: string[] = [];
  const beds = get('Beds');
  const baths = get('Baths');
  const area = get('Area');
  const unit = (v: string, one: string, many: string) => (/^\d+(\.\d+)?$/.test(v) ? `${v} ${v === '1' ? one : many}` : v);
  if (beds) out.push(unit(beds, 'bed', 'beds'));
  if (baths) out.push(unit(baths, 'bath', 'baths'));
  if (area) out.push(area);
  return out;
}

/** The blocks without the fact paragraphs and the viewing button that the listing box already shows. */
export function withoutListingParts(blocks: unknown[], listing: Listing): unknown[] {
  let buttonGone = !listing.viewing;
  return blocks.filter((b) => {
    if (!isNode(b)) return true;
    if (isFactParagraph(b)) return false;
    if (!buttonGone && b.type === 'button' && isNode(b.attrs) && (b.attrs as { url?: unknown }).url === listing.viewing!.href) {
      buttonGone = true;
      return false;
    }
    return true;
  });
}

/** Where a listing without its own button sends the visitor: the viewing page with the listing named. */
export function viewingHref(pageUrl: string, listingSlug: string): string {
  const [base, hash] = pageUrl.split('#', 2);
  return `${base}${base!.includes('?') ? '&' : '?'}property=${encodeURIComponent(listingSlug)}${hash ? `#${hash}` : ''}`;
}

/** Area names of the `areas` page: list items, else the first line with commas. At most 24. */
export function toAreas(blocks: unknown): string[] {
  if (!Array.isArray(blocks)) return [];
  const text = (n: unknown): string => {
    if (!n || typeof n !== 'object') return '';
    const node = n as { text?: unknown; content?: unknown };
    if (typeof node.text === 'string') return node.text;
    return Array.isArray(node.content) ? node.content.map(text).join(' ') : '';
  };
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  const list = blocks.find((b) => b && typeof b === 'object' && ['bulletList', 'orderedList'].includes((b as { type?: string }).type ?? ''));
  const items = list
    ? ((list as { content?: unknown[] }).content ?? []).map((i) => clean(text(i)))
    : (blocks.map((b) => clean(text(b))).find((l) => l.includes(',')) ?? '').split(',').map(clean);
  return items.filter((a) => a && a.length <= 60).slice(0, 24);
}
