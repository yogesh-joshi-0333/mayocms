/**
 * @module services/schema/safe-pattern.ts
 * @description A field `pattern` (a regular expression an admin defines in the Model Builder) is run against text that
 * visitors send. A badly written one ("catastrophic backtracking") can keep the server busy for minutes on a short
 * input. This refuses the usual dangerous shapes when the pattern is saved: a repeated group that itself repeats or
 * branches (`(a+)+`, `(a|aa)*`), back-references and look-around. Ordinary patterns (character classes, counted
 * repeats, optional groups) are fine. It is a conservative check, not a proof: input length is also capped at run time.
 */

/** Longest value a pattern is run against. */
export const MAX_PATTERN_INPUT = 10_000;

interface Quantifier {
  /** Repeats without a small fixed bound, so repeating it again nests repetition. */
  repeat: boolean;
  length: number;
}

function quantifierAt(p: string, i: number): Quantifier | null {
  const c = p[i];
  let q: Quantifier | null = null;
  if (c === '+' || c === '*') q = { repeat: true, length: 1 };
  else if (c === '?') q = { repeat: false, length: 1 };
  else if (c === '{') {
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(p.slice(i));
    if (m) {
      const unbounded = m[2] === '';
      const upper = m[2] === undefined ? Number(m[1]) : unbounded ? Infinity : Number(m[2]);
      q = { repeat: upper > 1 && (unbounded || m[2] !== undefined), length: m[0].length };
    }
  }
  if (q && (p[i + q.length] === '?' || p[i + q.length] === '+')) q.length += 1; // lazy or possessive form
  return q;
}

/** Why a pattern is refused, or null when it is acceptable. */
export function unsafePatternReason(pattern: string): string | null {
  const stack: Array<{ repeats: boolean; alternates: boolean }> = [];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (c === '\\') {
      const next = pattern[i + 1] ?? '';
      if (/[1-9]/.test(next) || next === 'k') return 'it uses a back-reference';
      i += 2;
    } else if (c === '[') {
      i += 1;
      if (pattern[i] === '^') i += 1;
      if (pattern[i] === ']') i += 1;
      while (i < pattern.length && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1;
      i += 1;
    } else if (c === '(') {
      if (pattern[i + 1] === '?') {
        if (!pattern.startsWith('(?:', i)) return 'it uses look-around or a named group';
        i += 3;
      } else {
        i += 1;
      }
      stack.push({ repeats: false, alternates: false });
    } else if (c === ')') {
      i += 1;
      const group = stack.pop();
      const q = quantifierAt(pattern, i);
      if (group && q?.repeat && (group.repeats || group.alternates)) return 'a repeated group contains repetition or a choice (catastrophic backtracking)';
      if (q) i += q.length;
      const parent = stack.at(-1);
      if (parent && group) {
        parent.repeats ||= group.repeats || Boolean(q?.repeat);
        parent.alternates ||= group.alternates;
      }
    } else if (c === '|') {
      const parent = stack.at(-1);
      if (parent) parent.alternates = true;
      i += 1;
    } else {
      const q = quantifierAt(pattern, i);
      if (q) {
        if (q.repeat) {
          const parent = stack.at(-1);
          if (parent) parent.repeats = true;
        }
        i += q.length;
      } else {
        i += 1;
      }
    }
  }
  return null;
}
