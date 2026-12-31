/**
 * @module services/schema/safe-pattern.ts
 * @description A field `pattern` (a regular expression an admin defines in the Model Builder) is run against text that
 * visitors send. A badly written one ("catastrophic backtracking") can keep the server busy for minutes on a short
 * input. This refuses the usual dangerous shapes when the pattern is saved: a repeated group that itself repeats or
 * branches (`(a+)+`, `(a|aa)*`), back-references and look-around. A repeated group holding an optional
 * atom (`(a?)+`, `(a{0,1})+`) is refused for the same reason: the group can match nothing, so the engine
 * tries every way of splitting the input between repetitions. Ordinary patterns (character classes, counted
 * repeats, optional groups that are not themselves repeated) are fine. Three or more open-ended repeats
 * right next to each other (`.*.*.*z`, `\w+\w+\w+!`), and more than eight optional atoms in a row, are
 * refused too: they are slow on a failing input of any length. It is a conservative check, not a proof:
 * input length is also capped at run time.
 */

/** Longest value a pattern is run against. */
export const MAX_PATTERN_INPUT = 10_000;

interface Quantifier {
  /** Repeats without a small fixed bound, so repeating it again nests repetition. */
  repeat: boolean;
  /** No upper bound (`*`, `+`, `{n,}`). */
  unbounded: boolean;
  /** May match nothing, so the next repeat can sit right next to the one before it. */
  optional: boolean;
  length: number;
}

function quantifierAt(p: string, i: number): Quantifier | null {
  const c = p[i];
  let q: Quantifier | null = null;
  if (c === '+' || c === '*') q = { repeat: true, unbounded: true, optional: c === '*', length: 1 };
  else if (c === '?') q = { repeat: false, unbounded: false, optional: true, length: 1 };
  else if (c === '{') {
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(p.slice(i));
    if (m) {
      const unbounded = m[2] === '';
      const upper = m[2] === undefined ? Number(m[1]) : unbounded ? Infinity : Number(m[2]);
      q = { repeat: upper > 1 && (unbounded || m[2] !== undefined), unbounded, optional: Number(m[1]) === 0, length: m[0].length };
    }
  }
  if (q && (p[i + q.length] === '?' || p[i + q.length] === '+')) q.length += 1; // lazy or possessive form
  return q;
}

/** Why a pattern is refused, or null when it is acceptable. */
export function unsafePatternReason(pattern: string): string | null {
  if (typeof pattern !== 'string' || !pattern) return 'it is not a readable pattern';
  const stack: Array<{ repeats: boolean; alternates: boolean; optional: boolean }> = [];
  // Open-ended repeats in a row at this level, and of the levels outside the groups we are in.
  let run = 0;
  const outer: number[] = [];
  // Optional atoms in a row at this level: each one doubles the ways a failing match can be split.
  let optionalRun = 0;
  const outerOptional: number[] = [];
  const TOO_MANY = 'it has several open-ended repeats in a row (very slow on some input)';
  const TOO_MANY_OPTIONAL = 'it has many optional parts in a row (very slow on some input)';
  /** What follows an item decides the run: an open-ended repeat adds one, an optional one is skipped, anything else ends it. */
  const afterItem = (at: number): string | null => {
    const q = quantifierAt(pattern, at);
    if (!q) {
      run = 0;
      optionalRun = 0;
    } else if (q.unbounded && ++run >= 3) return TOO_MANY;
    else if (!q.unbounded && !q.optional) run = 0;
    return null;
  };
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (c === '\\') {
      const next = pattern[i + 1] ?? '';
      if (/[1-9]/.test(next) || next === 'k') return 'it uses a back-reference';
      i += 2;
      const many = afterItem(i);
      if (many) return many;
    } else if (c === '[') {
      i += 1;
      if (pattern[i] === '^') i += 1;
      if (pattern[i] === ']') i += 1;
      while (i < pattern.length && pattern[i] !== ']') i += pattern[i] === '\\' ? 2 : 1;
      i += 1;
      const many = afterItem(i);
      if (many) return many;
    } else if (c === '(') {
      if (pattern[i + 1] === '?') {
        if (!pattern.startsWith('(?:', i)) return 'it uses look-around or a named group';
        i += 3;
      } else {
        i += 1;
      }
      stack.push({ repeats: false, alternates: false, optional: false });
      outer.push(run);
      run = 0;
      outerOptional.push(optionalRun);
      optionalRun = 0;
    } else if (c === ')') {
      i += 1;
      const group = stack.pop();
      run = outer.pop() ?? 0;
      optionalRun = outerOptional.pop() ?? 0;
      const many = afterItem(i);
      if (many) return many;
      const q = quantifierAt(pattern, i);
      if (group && q?.repeat && (group.repeats || group.alternates || group.optional)) {
        return 'a repeated group contains repetition, a choice or an optional part (catastrophic backtracking)';
      }
      if (q) {
        i += q.length;
        if (q.optional && ++optionalRun > 8) return TOO_MANY_OPTIONAL;
        if (!q.optional) optionalRun = 0;
      }
      const parent = stack.at(-1);
      if (parent && group) {
        parent.repeats ||= group.repeats || Boolean(q?.repeat);
        parent.alternates ||= group.alternates;
        parent.optional ||= group.optional || Boolean(q?.optional);
      }
    } else if (c === '|') {
      const parent = stack.at(-1);
      if (parent) parent.alternates = true;
      run = 0;
      optionalRun = 0;
      i += 1;
    } else {
      const q = quantifierAt(pattern, i);
      if (q) {
        const parent = stack.at(-1);
        if (parent) {
          if (q.repeat) parent.repeats = true;
          if (q.optional) parent.optional = true;
        }
        if (q.optional && ++optionalRun > 8) return TOO_MANY_OPTIONAL;
        if (!q.optional) optionalRun = 0;
        i += q.length;
      } else {
        i += 1;
        const many = afterItem(i);
        if (many) return many;
      }
    }
  }
  return null;
}
