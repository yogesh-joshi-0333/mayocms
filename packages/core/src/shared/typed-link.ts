/**
 * A link as a person types it, as an address that works: `example.com/shop` gets https, a mail address mailto:,
 * and a bare word is a page of this site. Empty (or only the `https://` a box starts with) is ''.
 */
export function typedLink(raw: string): string {
  const text = raw.trim();
  if (!text || /^https?:\/\/$/i.test(text)) return '';
  if (/^(https?:|mailto:|tel:|[/#?])/i.test(text)) return text;
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text)) return `mailto:${text}`;
  if (/^[\p{L}\d-]+(\.[\p{L}\d-]+)+(:\d+)?([/?#]\S*)?$/u.test(text)) return `https://${text}`;
  // Any other scheme stays as typed; the site refuses the unsafe ones.
  return /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `/${text}`;
}
