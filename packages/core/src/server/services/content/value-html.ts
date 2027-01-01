/**
 * @module services/content/value-html.ts
 * @description One stored value (a custom field, a model record's field) as the HTML a visitor sees.
 * Everything here is escaped: the results may be printed as they are.
 */
import { isPictureUrl } from '../../../shared/picture-url.js';
import { escapeHtml, sanitizeHref } from './tiptap-html.js';

/** A picture, file, web address or e-mail address. `about` describes a picture. */
export function addressHtml(type: 'media' | 'url' | 'email', value: string, about: string): string {
  if (!value) return '';
  const href = type === 'email' ? `mailto:${value}` : sanitizeHref(value);
  if (href === '#') return escapeHtml(value);
  if (type === 'media' && isPictureUrl(value)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(about)}" loading="lazy">`;
  return `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${escapeHtml(type === 'media' ? value.split('/').pop()! : value)}</a>`;
}

/** Repeating rows as a small table. */
export function rowsHtml(columns: Array<{ name: string; label: string }>, rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0 || columns.length === 0) return '';
  const cell = (v: unknown) => escapeHtml(typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? ''));
  const head = columns.map((c) => `<th scope="col">${escapeHtml(c.label)}</th>`).join('');
  return `<table><thead><tr>${head}</tr></thead><tbody>${rows.map((row) => `<tr>${columns.map((c) => `<td>${cell(row[c.name])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
