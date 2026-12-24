// Client quotes from the free FAQ and Testimonials plugin (mayo-faq), for the themes that show them (shared kit:
// free-themes/_shared/components/quotes.ts). No imports, so tests/unit/free-themes.test.ts can check it without a build.

export interface Quote {
  quote: string;
  name: string;
  role: string | null;
}

/**
 * Client quotes from the free FAQ and Testimonials plugin (`mayo-faq`), when it is installed and active.
 * Anything that is not a list of { quote, name, role? } strings is ignored, so the section just disappears.
 */
export function toQuotes(data: unknown, limit = 3): Quote[] {
  if (!Array.isArray(data)) return [];
  const out: Quote[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const { quote, name, role } = item as Record<string, unknown>;
    if (typeof quote !== 'string' || !quote.trim() || typeof name !== 'string' || !name.trim()) continue;
    out.push({ quote: quote.trim(), name: name.trim(), role: typeof role === 'string' && role.trim() ? role.trim() : null });
    if (out.length >= limit) break;
  }
  return out;
}
