/**
 * @module shared/seo-guidance.ts
 * @description Plain search-engine guidance while writing (task 129): a preview of
 * the title/description/address search results would show, plus checks that say
 * how to fix each problem. Deliberately no score — a number invites gaming it;
 * a sentence tells the writer what to do.
 */

import { truncateSeoText } from './seo.js';

export interface SeoGuidanceInput {
  title: string;
  seoTitle?: string | null;
  description?: string | null;
  excerpt?: string | null;
  slug?: string;
  siteUrl?: string;
  /** Heading levels in order, e.g. [2, 3, 2]. The page title is the h1. */
  headings?: number[];
  images?: Array<{ alt?: string | null }>;
  internalLinks?: number;
  externalLinks?: number;
}

export interface SeoCheck {
  id: 'title' | 'description' | 'slug' | 'headings' | 'image-alt' | 'internal-links';
  status: 'ok' | 'warn' | 'missing';
  message: string;
  fix: string;
}

export interface SeoGuidance {
  preview: { title: string; description: string; url: string };
  checks: SeoCheck[];
}

export function seoGuidance(input: SeoGuidanceInput): SeoGuidance {
  const title = (input.seoTitle?.trim() || input.title.trim());
  const rawDescription = input.description?.trim() || input.excerpt?.trim() || '';
  const description = rawDescription ? truncateSeoText(rawDescription, 155) : '';
  const slug = (input.slug ?? '').trim().replace(/^\/+|\/+$/g, '');
  const base = (input.siteUrl ?? '').trim().replace(/\/+$/, '');
  const url = slug ? `${base}/${slug}` : base || '/';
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
      : slug.length > 60 || /[^a-z0-9-]/.test(slug)
        ? { id: 'slug', status: 'warn', message: 'Address is long or has unusual characters.', fix: 'Keep the address short, lower-case, with hyphens between words.' }
        : { id: 'slug', status: 'ok', message: 'Address is short and readable.', fix: 'Nothing to change.' }
  );

  const headings = input.headings ?? [];
  let skipped = false;
  let prev = 1;
  for (const h of headings) {
    if (h > prev + 1) skipped = true;
    prev = h;
  }
  checks.push(
    headings.length === 0
      ? { id: 'headings', status: 'warn', message: 'No headings in the text.', fix: 'Break long text up with headings so readers can scan it.' }
      : skipped
        ? { id: 'headings', status: 'warn', message: 'A heading level is skipped (for example h2 then h4).', fix: 'Use heading levels in order: h2, then h3 under it.' }
        : { id: 'headings', status: 'ok', message: 'Headings are in order.', fix: 'Nothing to change.' }
  );

  const images = input.images ?? [];
  const missingAlt = images.filter((i) => !i.alt?.trim()).length;
  checks.push(
    images.length === 0
      ? { id: 'image-alt', status: 'ok', message: 'No pictures in the text.', fix: 'Nothing to change.' }
      : missingAlt > 0
        ? { id: 'image-alt', status: 'warn', message: `${missingAlt} of ${images.length} pictures have no alt text.`, fix: 'Describe each picture in a few words for readers who cannot see it.' }
        : { id: 'image-alt', status: 'ok', message: 'Every picture has alt text.', fix: 'Nothing to change.' }
  );

  checks.push(
    (input.internalLinks ?? 0) === 0
      ? { id: 'internal-links', status: 'warn', message: 'No links to your other pages.', fix: 'Link to a related page on this site where it helps the reader.' }
      : { id: 'internal-links', status: 'ok', message: 'Links to your other pages.', fix: 'Nothing to change.' }
  );

  return { preview: { title, description, url }, checks };
}
