// Client quotes and common questions from the free FAQ and Testimonials plugin (mayo-faq), for the themes that
// show them (shared kit: free-themes/_shared/components/quotes.ts). No imports, so tests/unit/free-themes.test.ts can check it without a build.

export interface Quote {
  quote: string;
  name: string;
  role: string | null;
}

export interface Question {
  question: string;
  answer: string;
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

/** Questions from the same plugin (its `faq` data); anything that is not { question, answer } strings is ignored. */
export function toQuestions(data: unknown, limit = 4): Question[] {
  if (!Array.isArray(data)) return [];
  const out: Question[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const { question, answer } = item as Record<string, unknown>;
    if (typeof question !== 'string' || !question.trim() || typeof answer !== 'string' || !answer.trim()) continue;
    out.push({ question: question.trim(), answer: answer.trim() });
    if (out.length >= limit) break;
  }
  return out;
}
