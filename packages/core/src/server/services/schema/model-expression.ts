/**
 * @module services/schema/model-expression.ts
 * @description Computed Model Builder fields: a tiny expression language parsed and evaluated here,
 * never by eval / new Function / vm. Grammar: numbers, 'strings', true/false/null, field names,
 * + - * / %, comparisons, && || !, `a ? b : c`, parentheses and the functions in FUNCTIONS.
 * Field names resolve only to the model's own fields (checked at model save); functions only to the whitelist.
 */

export type ExprType = 'number' | 'string' | 'boolean' | 'any';
type Value = number | string | boolean | null;

export type ExprNode =
  | { k: 'lit'; v: Value }
  | { k: 'ref'; name: string }
  | { k: 'un'; op: '-' | '!'; a: ExprNode }
  | { k: 'bin'; op: string; a: ExprNode; b: ExprNode }
  | { k: 'cond'; c: ExprNode; a: ExprNode; b: ExprNode }
  | { k: 'call'; fn: string; args: ExprNode[] };

export const EXPRESSION_MAX_LENGTH = 500;
const MAX_DEPTH = 32;
const MAX_STEPS = 10_000;
const MAX_STRING = 100_000;

export class ExpressionError extends Error {}

// ---------------------------------------------------------------------------------------------
// Parser

type Token = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'id'; v: string } | { t: 'op'; v: string };
const OPERATORS = ['&&', '||', '==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '%', '!', '?', ':', '(', ')', ','];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (num) {
      const value = Number(num[0]);
      if (!Number.isFinite(value)) throw new ExpressionError(`The number at position ${i + 1} is too large.`);
      out.push({ t: 'num', v: value });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let s = '';
      let j = i + 1;
      for (; j < src.length && src[j] !== c; j++) {
        if (src[j] === '\\') {
          j++;
          const e = src[j];
          if (e === undefined) break;
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
        } else {
          if (src[j]! < ' ' && src[j] !== '\t') throw new ExpressionError(`Control characters are not allowed in text at position ${j + 1}.`);
          s += src[j];
        }
      }
      if (j >= src.length) throw new ExpressionError(`Unterminated text starting at position ${i + 1}.`);
      out.push({ t: 'str', v: s });
      i = j + 1;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExpressionError(`Unexpected character ${c < ' ' || c === '\u007f' ? '(control character)' : `"${c}"`} at position ${i + 1}.`);
    out.push({ t: 'op', v: op });
    i += op.length;
  }
  return out;
}

export function parseExpression(src: string): ExprNode {
  if (typeof src !== 'string' || src.trim() === '') throw new ExpressionError('The expression is empty.');
  if (src.length > EXPRESSION_MAX_LENGTH) throw new ExpressionError(`The expression is longer than ${EXPRESSION_MAX_LENGTH} characters.`);
  const tokens = tokenize(src);
  let pos = 0;
  let depth = 0;
  const peek = () => tokens[pos];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExpressionError(`Expected "${v}"${peek() ? ` but found "${String(peek()!.v)}"` : ' at the end'}.`);
    pos++;
  };
  const nested = <T>(fn: () => T): T => {
    if (++depth > MAX_DEPTH) throw new ExpressionError(`The expression is nested more than ${MAX_DEPTH} levels deep.`);
    try {
      return fn();
    } finally {
      depth--;
    }
  };
  const binary = (next: () => ExprNode, ops: string[]) => (): ExprNode => {
    let a = next();
    while (peek()?.t === 'op' && ops.includes(peek()!.v as string)) {
      const op = String(tokens[pos++]!.v);
      a = { k: 'bin', op, a, b: next() };
    }
    return a;
  };

  const primary = (): ExprNode => {
    const tok = tokens[pos++];
    if (!tok) throw new ExpressionError('The expression ends too early.');
    if (tok.t === 'num') return { k: 'lit', v: tok.v };
    if (tok.t === 'str') return { k: 'lit', v: tok.v };
    if (tok.t === 'id') {
      if (tok.v === 'true' || tok.v === 'false') return { k: 'lit', v: tok.v === 'true' };
      if (tok.v === 'null') return { k: 'lit', v: null };
      if (isOp('(')) {
        pos++;
        const args: ExprNode[] = [];
        while (!isOp(')')) {
          args.push(ternary());
          if (!isOp(',')) break;
          pos++;
        }
        expect(')');
        return { k: 'call', fn: tok.v, args };
      }
      return { k: 'ref', name: tok.v };
    }
    if (tok.v === '(') {
      const inner = ternary();
      expect(')');
      return inner;
    }
    throw new ExpressionError(`Unexpected "${tok.v}".`);
  };
  const unary = (): ExprNode =>
    nested(() => {
      if (isOp('-') || isOp('!')) {
        const op = String(tokens[pos++]!.v) as '-' | '!';
        return { k: 'un', op, a: unary() };
      }
      return primary();
    });
  const mul = binary(unary, ['*', '/', '%']);
  const add = binary(mul, ['+', '-']);
  const cmp = binary(add, ['<', '<=', '>', '>=']);
  const eq = binary(cmp, ['==', '!=']);
  const and = binary(eq, ['&&']);
  const or = binary(and, ['||']);
  function ternary(): ExprNode {
    return nested(() => {
      const c = or();
      if (!isOp('?')) return c;
      pos++;
      const a = ternary();
      expect(':');
      return { k: 'cond', c, a, b: ternary() };
    });
  }

  const node = ternary();
  if (pos < tokens.length) throw new ExpressionError(`Unexpected "${String(tokens[pos]!.v)}" after the end of the expression.`);
  return node;
}

/** Field names an expression reads. Damaged/cyclic hand-built nodes are refused, not recursed into for ever. */
export function expressionRefs(node: ExprNode, out = new Set<string>()): Set<string> {
  const seen = new Set<object>();
  const walk = (n: ExprNode, depth: number): void => {
    if (!n || typeof n !== 'object' || depth > 1000 || seen.has(n)) throw new ExpressionError('The expression is damaged or nested too deeply.');
    seen.add(n);
    try {
      switch (n.k) {
        case 'ref':
          if (typeof n.name !== 'string') throw new ExpressionError('The expression is damaged.');
          out.add(n.name);
          break;
        case 'un':
          walk(n.a, depth + 1);
          break;
        case 'bin':
          walk(n.a, depth + 1);
          walk(n.b, depth + 1);
          break;
        case 'cond':
          for (const child of [n.c, n.a, n.b]) walk(child, depth + 1);
          break;
        case 'call':
          if (!Array.isArray(n.args)) throw new ExpressionError('The expression is damaged.');
          for (const child of n.args) walk(child, depth + 1);
          break;
        case 'lit':
          break;
        default:
          throw new ExpressionError('The expression is damaged.');
      }
    } finally {
      seen.delete(n);
    }
  };
  walk(node, 0);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Type check

const common = (a: ExprType, b: ExprType): ExprType => (a === b ? a : 'any');
const fits = (t: ExprType, want: ExprType) => t === want || t === 'any';

interface FnSpec {
  min: number;
  max: number;
  /** Required argument type (per position, last one repeats); undefined = anything. */
  args?: ExprType[];
  result: (types: ExprType[]) => ExprType;
}
const FUNCTIONS = new Map<string, FnSpec>([
  ['concat', { min: 1, max: 20, result: () => 'string' }],
  ['upper', { min: 1, max: 1, args: ['string'], result: () => 'string' }],
  ['lower', { min: 1, max: 1, args: ['string'], result: () => 'string' }],
  ['len', { min: 1, max: 1, args: ['string'], result: () => 'number' }],
  ['round', { min: 1, max: 2, args: ['number'], result: () => 'number' }],
  ['min', { min: 1, max: 20, args: ['number'], result: () => 'number' }],
  ['max', { min: 1, max: 20, args: ['number'], result: () => 'number' }],
  ['coalesce', { min: 1, max: 20, result: (t) => t.reduce(common) }],
  ['if', { min: 3, max: 3, result: (t) => common(t[1]!, t[2]!) }],
]);
export const EXPRESSION_FUNCTIONS = [...FUNCTIONS.keys()];

const EXPR_TYPES: readonly string[] = ['number', 'string', 'boolean', 'any'];
const BIN_OPS: readonly string[] = ['+', '-', '*', '/', '%', '<', '<=', '>', '>=', '==', '!=', '&&', '||'];

/** Checks types and returns the result type. `typeOf` returns undefined for an unknown field. */
export function checkExpression(node: ExprNode, typeOf: (name: string) => ExprType | undefined): ExprType {
  let depth = 0;
  const check = (n: ExprNode): ExprType => {
    if (!n || typeof n !== 'object' || ++depth > 1000) throw new ExpressionError('The expression is damaged or nested too deeply.');
    try {
      return checkNode(n);
    } finally {
      depth--;
    }
  };
  const checkNode = (n: ExprNode): ExprType => {
    switch (n.k) {
      case 'lit': {
        if (n.v !== null && !['number', 'string', 'boolean'].includes(typeof n.v)) throw new ExpressionError('The expression is damaged.');
        if (typeof n.v === 'number' && !Number.isFinite(n.v)) throw new ExpressionError('A number in the expression is too large.');
        return n.v === null ? 'any' : (typeof n.v as ExprType);
      }
      case 'ref': {
        const t = typeof n.name === 'string' ? typeOf(n.name) : undefined;
        if (!t || !EXPR_TYPES.includes(t)) throw new ExpressionError(`Unknown field "${String(n.name).slice(0, 60)}".`);
        return t;
      }
      case 'un': {
        const t = check(n.a);
        if (n.op === '-' && !fits(t, 'number')) throw new ExpressionError(`"-" needs a number, not ${t}.`);
        return n.op === '-' ? 'number' : 'boolean';
      }
      case 'cond':
        check(n.c);
        return common(check(n.a), check(n.b));
      case 'call': {
        if (!Array.isArray(n.args)) throw new ExpressionError('The expression is damaged.');
        const spec = FUNCTIONS.get(n.fn);
        if (!spec) throw new ExpressionError(`Unknown function "${n.fn}". Allowed: ${EXPRESSION_FUNCTIONS.join(', ')}.`);
        if (n.args.length < spec.min || n.args.length > spec.max) {
          throw new ExpressionError(`${n.fn}() takes ${spec.min === spec.max ? spec.min : `${spec.min} to ${spec.max}`} argument(s).`);
        }
        const types = n.args.map(check);
        types.forEach((t, i) => {
          const want = spec.args?.[Math.min(i, spec.args.length - 1)];
          if (want && !fits(t, want)) throw new ExpressionError(`${n.fn}() needs ${want} arguments, not ${t}.`);
        });
        return spec.result(types);
      }
      case 'bin': {
        if (!BIN_OPS.includes(n.op)) throw new ExpressionError(`Unknown operator "${String(n.op).slice(0, 20)}".`);
        const a = check(n.a);
        const b = check(n.b);
        const fail = (): never => {
          throw new ExpressionError(`Cannot use "${n.op}" on ${a} and ${b}${n.op === '+' ? ' (use concat() to join text)' : ''}.`);
        };
        if (n.op === '&&' || n.op === '||' || n.op === '==' || n.op === '!=') return 'boolean';
        if (n.op === '+') {
          if (a === 'any' || b === 'any') return a === 'boolean' || b === 'boolean' ? fail() : 'any';
          if (a === b && a !== 'boolean') return a;
          return fail();
        }
        if (['<', '<=', '>', '>='].includes(n.op)) {
          if (a === 'boolean' || b === 'boolean' || (a !== 'any' && b !== 'any' && a !== b)) fail();
          return 'boolean';
        }
        if (!fits(a, 'number') || !fits(b, 'number')) fail();
        return 'number';
      }
      default:
        throw new ExpressionError('The expression is damaged.');
    }
  };
  return check(node);
}

// ---------------------------------------------------------------------------------------------
// Evaluation

class EvalError extends Error {}
const truthy = (v: Value) => v !== null && v !== false && v !== 0 && v !== '';

/**
 * Evaluates a checked expression. `get` returns a field's value. Runtime problems (a null operand,
 * division by zero, a mixed type through an untyped value, limits) give null, never an exception.
 */
export function evaluateExpression(node: ExprNode, get: (name: string) => Value): Value {
  let steps = 0;
  const str = (s: string) => {
    if (s.length > MAX_STRING) throw new EvalError('text too long');
    return s;
  };
  const num = (v: Value): number => {
    if (typeof v !== 'number') throw new EvalError('number expected');
    return v;
  };
  const text = (v: Value): string => {
    if (typeof v !== 'string') throw new EvalError('text expected');
    return v;
  };
  const finite = (n: number) => {
    if (!Number.isFinite(n)) throw new EvalError('not a finite number');
    return n;
  };
  const clean = (v: Value): Value => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    throw new EvalError('damaged value');
  };
  const ev = (n: ExprNode): Value => {
    if (++steps > MAX_STEPS) throw new EvalError('too many steps');
    if (!n || typeof n !== 'object') throw new EvalError('damaged expression');
    switch (n.k) {
      case 'lit':
        return clean(n.v);
      case 'ref':
        return clean(get(n.name));
      case 'un': {
        const a = ev(n.a);
        if (n.op === '!') return !truthy(a);
        return a === null ? null : finite(-num(a));
      }
      case 'cond':
        return truthy(ev(n.c)) ? ev(n.a) : ev(n.b);
      case 'call':
        return call(n.fn, n.args);
      case 'bin': {
        if (n.op === '&&') return truthy(ev(n.a)) ? truthy(ev(n.b)) : false;
        if (n.op === '||') return truthy(ev(n.a)) ? true : truthy(ev(n.b));
        if (!BIN_OPS.includes(n.op)) throw new EvalError('unknown operator');
        const a = ev(n.a);
        const b = ev(n.b);
        if (n.op === '==') return a === b;
        if (n.op === '!=') return a !== b;
        if (a === null || b === null) return null;
        if (n.op === '+') {
          if (typeof a === 'string' && typeof b === 'string') return str(a + b);
          return finite(num(a) + num(b));
        }
        if (['<', '<=', '>', '>='].includes(n.op)) {
          if (typeof a !== typeof b || typeof a === 'boolean') throw new EvalError('cannot compare');
          return n.op === '<' ? a < b : n.op === '<=' ? a <= b : n.op === '>' ? a > b : a >= b;
        }
        const x = num(a);
        const y = num(b);
        if ((n.op === '/' || n.op === '%') && y === 0) return null;
        return finite(n.op === '-' ? x - y : n.op === '*' ? x * y : n.op === '/' ? x / y : x % y);
      }
      default:
        throw new EvalError('damaged expression');
    }
  };
  const call = (fn: string, args: ExprNode[]): Value => {
    if (!Array.isArray(args)) throw new EvalError('damaged expression');
    if (fn === 'if') return truthy(ev(args[0]!)) ? ev(args[1]!) : ev(args[2]!);
    if (fn === 'coalesce') {
      for (const a of args) {
        const v = ev(a);
        if (v !== null) return v;
      }
      return null;
    }
    const vals = args.map(ev);
    if (fn === 'concat') return str(vals.map((v) => (v === null ? '' : String(v))).join(''));
    if (vals.some((v) => v === null)) return null;
    switch (fn) {
      case 'upper':
        return str(text(vals[0]!).toUpperCase());
      case 'lower':
        return str(text(vals[0]!).toLowerCase());
      case 'len':
        return text(vals[0]!).length;
      case 'round': {
        const digits = Math.min(10, Math.max(0, Math.trunc(vals[1] === undefined ? 0 : num(vals[1]))));
        const x = num(vals[0]!);
        const r = Math.round(x * 10 ** digits) / 10 ** digits;
        return Number.isFinite(r) ? r : finite(x); // numbers that large have no decimals left to round
      }
      case 'min':
        return finite(Math.min(...vals.map(num)));
      case 'max':
        return finite(Math.max(...vals.map(num)));
    }
    throw new EvalError(`unknown function ${fn}`);
  };
  try {
    return ev(node);
  } catch (err) {
    if (err instanceof EvalError) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------
// Computed fields of a model

interface FieldLike {
  name: string;
  type: string;
  expression?: string;
}

/** Expression type of a stored field; null = cannot be used in expressions. */
function storedType(type: string): ExprType | null {
  if (type === 'number' || type === 'decimal') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'json' || type === 'manyToMany' || type === 'multiselect' || type === 'computed') return null;
  return 'string';
}

export interface CompiledComputed {
  name: string;
  node: ExprNode;
  type: ExprType;
}

/**
 * Parses and type-checks every computed field. Returns them in evaluation order (dependencies first).
 * Throws ExpressionError naming the field for syntax errors, unknown or unusable fields, cycles and type errors.
 * `extra` are built-in columns readable by expressions (id, created_at, …).
 */
export function compileComputedFields(fields: FieldLike[], extra: Record<string, ExprType>): CompiledComputed[] {
  if (!Array.isArray(fields)) throw new ExpressionError('Model fields are damaged.');
  const byName = new Map<string, FieldLike>();
  for (const f of fields) {
    if (!f || typeof f.name !== 'string' || typeof f.type !== 'string') throw new ExpressionError('Model fields are damaged.');
    if (byName.has(f.name)) throw new ExpressionError(`Field "${f.name}" is defined more than once.`);
    byName.set(f.name, f);
  }
  const parsed = new Map<string, ExprNode>();
  for (const f of fields) {
    if (f.type !== 'computed') continue;
    try {
      parsed.set(f.name, parseExpression(f.expression ?? ''));
    } catch (err) {
      throw new ExpressionError(`Computed field "${f.name}": ${(err as Error).message}`);
    }
  }
  const types = new Map<string, ExprType>();
  const order: CompiledComputed[] = [];
  const visiting: string[] = [];
  const resolve = (name: string): ExprType => {
    const done = types.get(name);
    if (done) return done;
    if (visiting.includes(name)) {
      throw new ExpressionError(`Computed fields depend on each other in a cycle: ${[...visiting.slice(visiting.indexOf(name)), name].join(' → ')}.`);
    }
    visiting.push(name);
    const node = parsed.get(name)!;
    let type: ExprType;
    try {
      type = checkExpression(node, (ref) => {
        if (extra && Object.hasOwn(extra, ref)) return EXPR_TYPES.includes(extra[ref]!) ? extra[ref] : undefined;
        const f = byName.get(ref);
        if (!f) return undefined;
        if (f.type === 'computed') return resolve(ref);
        const t = storedType(f.type);
        if (!t) throw new ExpressionError(`Field "${ref}" (${f.type}) cannot be used in an expression.`);
        return t;
      });
    } catch (err) {
      if (err instanceof ExpressionError && err.message.startsWith('Computed field')) throw err;
      throw new ExpressionError(`Computed field "${name}": ${(err as Error).message}`);
    }
    visiting.splice(visiting.indexOf(name), 1);
    types.set(name, type);
    order.push({ name, node, type });
    return type;
  };
  for (const name of parsed.keys()) resolve(name);
  return order;
}
