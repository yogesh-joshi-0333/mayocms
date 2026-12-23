/**
 * @module services/email/email-html.ts
 * @description Safe HTML for outgoing email: the strict content allowlist (no scripts, styles,
 * images, forms or event attributes), links only to absolute http/https/mailto URLs, and a
 * plain-text twin built from the same HTML so every message also reads without HTML.
 */

import { sanitizePluginHtml } from '../content/html-sanitizer.js';
import { decodeEntities } from '../content/design-sanitizer.js';

/** Most HTML a single email body may carry (before sanitising). */
export const EMAIL_HTML_MAX = 100_000;

/**
 * Sanitises an email body. Relative links mean nothing in a mail client, so they lose their href
 * (the link text stays). Returns '' when nothing readable is left.
 */
export function sanitizeEmailHtml(html: string): string {
  const cleaned = sanitizePluginHtml(html).replace(/<a href="(\/[^"]*)" rel="noopener noreferrer">/g, '<a>');
  return htmlToText(cleaned) ? cleaned : '';
}

/** Plain-text twin of (already sanitised) email HTML: block tags become line breaks, links keep their URL. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<a href="([^"]*)"[^<>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const url = decodeEntities(href);
      const plain = label.replace(/<[^<>]*>/g, '').trim();
      const shown = url.startsWith('mailto:') ? url.slice(7) : url;
      return plain && decodeEntities(plain) !== shown ? `${plain} (${shown})` : shown;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^<>]*>/gi, '\n- ')
    .replace(/<\/(?:p|h[1-6]|blockquote|pre|tr|table|ul|ol)>/gi, '\n\n')
    .replace(/<\/t[hd]>/gi, '\t')
    .replace(/<[^<>]*>/g, '');
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
