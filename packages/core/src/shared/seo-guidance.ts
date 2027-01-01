/**
 * @module shared/seo-guidance.ts
 * @description Plain search-engine guidance while writing (task 129): a preview of
 * the title/description/address search results would show, plus checks that say
 * how to fix each problem. Deliberately no score — a number invites gaming it;
 * a sentence tells the writer what to do.
 */

import { isNoindexRobots, normalizeCanonicalOverride, normalizeSeoRobots, truncateSeoText } from './seo.js';

export interface SeoGuidanceInput {
  title: string;
  seoTitle?: string | null;
  description?: string | null;
  excerpt?: string | null;
  slug?: string;
  siteUrl?: string;
  /** Canonical override as typed; the preview shows it, junk is dropped like the server drops it. */
  canonicalUrl?: string | null;
  /** Per-page robots setting; pass it (even empty) to get the indexing check. */
  seoRobots?: string | null;
  /** Heading levels in order, e.g. [2, 3, 2]. The page title is the h1. */
  headings?: number[];
  /** A decorative picture renders alt="" on purpose and needs no description. */
  images?: Array<{ alt?: string | null; decorative?: boolean }>;
  internalLinks?: number;
  externalLinks?: number;
}

export interface SeoCheck {
  id: 'title' | 'description' | 'slug' | 'indexing' | 'headings' | 'image-alt' | 'internal-links';
  status: 'ok' | 'warn' | 'missing';
  message: string;
  fix: string;
}

export interface SeoGuidance {
  preview: { title: string; description: string; url: string };
  checks: SeoCheck[];
}

export function seoGuidance(input: SeoGuidanceInput): SeoGuidance {
  // One line, as a search result shows it; the preview is cut where the
  // check below says search results cut it, like the description already was.
  const title = (input.seoTitle?.trim() || input.title.trim()).replace(/\s+/g, ' ');
  // Measured as search results show it: one line, runs of space collapsed.
  const rawDescription = (input.description?.trim() || input.excerpt?.trim() || '').replace(/\s+/g, ' ');
  const description = rawDescription ? truncateSeoText(rawDescription, 155) : '';
  const slug = (input.slug ?? '').trim().replace(/^\/+|\/+$/g, '');
  const base = (input.siteUrl ?? '').trim().replace(/\/+$/, '');
  const canonical = normalizeCanonicalOverride(input.canonicalUrl);
  const url = canonical
    ? canonical.startsWith('/')
      ? `${base}${canonical}`
      : canonical
    : slug
      ? `${base}/${slug}`
      : base || '/';
  const checks: SeoCheck[] = [];

  checks.push(
    !title
      ? { id: 'title', status: 'missing', message: 'No title yet.', fix: 'Write a title that says what this page is about.' }
      : title.length > 60
        ? { id: 'title', status: 'warn', message: `Title is ${title.length} characters; search results usually cut it near 60.`, fix: 'Shorten the SEO title so the important words come first.' }
        : { id: 'title', status: 'ok', message: 'Title fits search results.', fix: 'Nothing to change.' }
  );

  checks.push(
    !rawDescription
      ? { id: 'description', status: 'missing', message: 'No description or excerpt.', fix: 'Write one or two sentences that make a reader want to open this page.' }
      : rawDescription.length > 155
        ? { id: 'description', status: 'warn', message: `Description is ${rawDescription.length} characters; search results usually cut it near 155.`, fix: 'Shorten it, or move the important part to the start.' }
        : rawDescription.length < 50
          ? { id: 'description', status: 'warn', message: 'Description is very short.', fix: 'Add a sentence about what the reader will find here.' }
          : { id: 'description', status: 'ok', message: 'Description fits search results.', fix: 'Nothing to change.' }
  );

  checks.push(
    !slug
      ? { id: 'slug', status: 'missing', message: 'No address yet.', fix: 'Give the page a short address with its main words.' }
      : slug.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/.test(slug)
        ? { id: 'slug', status: 'warn', message: 'Address is long or has unusual characters.', fix: 'Keep the address short, lower-case, with hyphens between words.' }
        : { id: 'slug', status: 'ok', message: 'Address is short and readable.', fix: 'Nothing to change.' }
  );

  if (input.seoRobots !== undefined) {
    const robots = normalizeSeoRobots(input.seoRobots);
    checks.push(
      isNoindexRobots(input.seoRobots)
        ? { id: 'indexing', status: 'warn', message: 'Search engines are told to hide this page, so it will not appear in search results.', fix: 'That is right for a private or thank-you page; otherwise set Search engines back to Normal.' }
        : robots === 'nofollow'
          ? { id: 'indexing', status: 'warn', message: 'Search engines may list this page but are told not to follow its links.', fix: 'That is rarely needed; set Search engines back to Normal unless you mean it.' }
          : { id: 'indexing', status: 'ok', message: 'Search engines may list this page.', fix: 'Nothing to change.' }
    );
  }

  const headings = input.headings ?? [];
  let skipped = false;
  let extraH1 = false;
  let junkLevel = false;
  let prev = 1;
  for (const h of headings) {
    if (!Number.isInteger(h) || h < 1 || h > 6) {
      junkLevel = true;
      continue;
    }
    // The page title is the one h1; a Heading 1 in the text makes two.
    if (h === 1) extraH1 = true;
    if (h > prev + 1) skipped = true;
    prev = h;
  }
  checks.push(
    headings.length === 0
      ? { id: 'headings', status: 'warn', message: 'No headings in the text.', fix: 'Break long text up with headings so readers can scan it.' }
      : extraH1
        ? { id: 'headings', status: 'warn', message: 'The text has a Heading 1, and the page title already is one.', fix: 'Make it a Heading 2, and use Heading 3 under it.' }
        : skipped || junkLevel
          ? { id: 'headings', status: 'warn', message: 'A heading level is skipped (for example h2 then h4).', fix: 'Use heading levels in order: h2, then h3 under it.' }
          : { id: 'headings', status: 'ok', message: 'Headings are in order.', fix: 'Nothing to change.' }
  );

  const images = (input.images ?? []).filter((i) => i.decorative !== true);
  const missingAlt = images.filter((i) => !i.alt?.trim()).length;
  checks.push(
    images.length === 0
      ? { id: 'image-alt', status: 'ok', message: 'No pictures need a description.', fix: 'Nothing to change.' }
      : missingAlt > 0
        ? { id: 'image-alt', status: 'warn', message: `${missingAlt} of ${images.length} pictures have no alt text.`, fix: 'Describe each picture in a few words for readers who cannot see it, or mark it decorative.' }
        : { id: 'image-alt', status: 'ok', message: 'Every picture has alt text.', fix: 'Nothing to change.' }
  );

  const internalLinks = Number.isFinite(input.internalLinks) ? Math.floor(input.internalLinks!) : 0;
  checks.push(
    internalLinks <= 0
      ? { id: 'internal-links', status: 'warn', message: 'No links to your other pages.', fix: 'Link to a related page on this site where it helps the reader.' }
      : { id: 'internal-links', status: 'ok', message: 'Links to your other pages.', fix: 'Nothing to change.' }
  );

  return { preview: { title: truncateSeoText(title, 60), description, url }, checks };
}
