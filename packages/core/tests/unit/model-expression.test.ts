import { describe, expect, it } from 'vitest';
import {
  compileComputedFields,
  evaluateExpression,
  ExpressionError,
  parseExpression,
} from '../../src/server/services/schema/model-expression.js';
import { ModelInputSchema, planModelChange, type ModelDefinition } from '../../src/server/services/schema/model-ddl.js';
import { modelTypesSource } from '../../src/server/services/schema/model-service.js';

const fields = [
  { name: 'name', type: 'text' },
  { name: 'price', type: 'decimal' },
  { name: 'qty', type: 'number' },
  { name: 'active', type: 'boolean' },
  { name: 'meta', type: 'json' },
  { name: 'tags', type: 'manyToMany' },
];
const builtins = { id: 'string', created_at: 'string', updated_at: 'string' } as const;

/** Compiles one computed field `c = expr` over `fields` and evaluates it on `rec`. */
function run(expression: string, rec: Record<string, number | string | boolean | null> = {}) {
  const [compiled] = compileComputedFields([...fields, { name: 'c', type: 'computed', expression }], builtins);
  return evaluateExpression(compiled!.node, (n) => (Object.hasOwn(rec, n) ? rec[n]! : null));
}
const compileError = (expression: string, extra: Array<{ name: string; type: string; expression?: string }> = []) => {
  try {
    compileComputedFields([...fields, ...extra, { name: 'c', type: 'computed', expression }], builtins);
  } catch (err) {
    expect(err).toBeInstanceOf(ExpressionError);
    return (err as Error).message;
  }
  throw new Error(`expected "${expression}" to be refused`);
};

describe('computed field expressions', () => {
  it('evaluates arithmetic, precedence, text, comparisons, logic, ternary and functions', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('10 % 4 - -1')).toBe(3);
    expect(run('round(price * qty * 1.2, 2)', { price: 9.99, qty: 3 })).toBe(35.96);
    expect(run("name + '!'", { name: 'Mug' })).toBe('Mug!');
    expect(run("concat(upper(name), ' x', qty, ' ', active)", { name: 'mug', qty: 2, active: true })).toBe('MUG x2 true');
    expect(run('lower("ÄB") + \'\\\'q\'')).toBe("äb'q");
    expect(run('len(name) >= 3 && !active', { name: 'Mug', active: false })).toBe(true);
    expect(run("qty > 10 ? 'bulk' : qty > 0 ? 'some' : 'none'", { qty: 5 })).toBe('some');
    expect(run('min(qty, 4, 7) + max(1, qty)', { qty: 2 })).toBe(4);
    expect(run("coalesce(name, 'unnamed')", {})).toBe('unnamed');
    expect(run("if(active, 'on', 'off')", { active: true })).toBe('on');
    expect(run('id == null || created_at != updated_at', { id: 'x', created_at: 'a', updated_at: 'a' })).toBe(false);
  });

  it('gives null instead of failing at runtime', () => {
    expect(run('price * qty', { price: 2 })).toBeNull(); // qty is null
    expect(run('qty / 0', { qty: 1 })).toBeNull();
    expect(run('qty % 0', { qty: 1 })).toBeNull();
    expect(run("upper(name) + '!'", {})).toBeNull();
    expect(run('round(qty, 400)', { qty: 1e308 })).toBe(1e308);
    expect(run('qty * qty', { qty: 1e200 })).toBeNull(); // Infinity
    // Text that grows past the limit stops instead of eating memory.
    expect(run('concat(name, name, name, name, name, name, name, name, name, name, name, name)', { name: 'x'.repeat(10_000) })).toBeNull();
  });

  it('chains computed fields in dependency order', () => {
    const compiled = compileComputedFields(
      [
        { name: 'total', type: 'computed', expression: 'net + tax' },
        { name: 'tax', type: 'computed', expression: 'round(net * 0.2, 2)' },
        { name: 'net', type: 'number' },
      ],
      builtins
    );
    expect(compiled.map((c) => c.name)).toEqual(['tax', 'total']);
    const rec: Record<string, number | null> = { net: 10 };
    for (const c of compiled) rec[c.name] = evaluateExpression(c.node, (n) => rec[n] ?? null) as number;
    expect(rec.total).toBe(12);
  });

  it('refuses syntax errors, unknown names, cycles and type errors with clear messages', () => {
    expect(compileError('price +')).toMatch(/Computed field "c": .*ends too early/);
    expect(compileError('missing * 2')).toMatch(/Unknown field "missing"/);
    expect(compileError('meta')).toMatch(/"meta" \(json\) cannot be used/);
    expect(compileError('len(tags)')).toMatch(/"tags" \(manyToMany\) cannot be used/);
    expect(compileError('name - 1')).toMatch(/Cannot use "-" on string and number/);
    expect(compileError("qty + 'x'")).toMatch(/use concat\(\)/);
    expect(compileError('upper(qty)')).toMatch(/upper\(\) needs string/);
    expect(compileError('round()')).toMatch(/round\(\) takes 1 to 2/);
    expect(compileError('active < 1')).toMatch(/Cannot use "<"/);
    expect(compileError("'open")).toMatch(/Unterminated text/);
    expect(compileError('1 2')).toMatch(/after the end/);
    expect(compileError('c + 1')).toMatch(/cycle: c → c/);
    expect(compileError('b + 1', [{ name: 'b', type: 'computed', expression: 'c * 2' }])).toMatch(/cycle: (c → b → c|b → c → b)/);
  });

  it('refuses code injection and abuse: no property access, globals, calls or eval', () => {
    const attacks = [
      'constructor',
      '__proto__',
      'this',
      'process.exit(1)',
      "name.constructor.constructor('return process')()",
      'globalThis',
      "eval('1')",
      "Function('return 1')()",
      'require("fs")',
      'name[0]',
      'qty = 1',
      '`x`',
      'x => x',
      '{}',
      '[1]',
      'toString()',
      'hasOwnProperty(name)',
      'new Date()',
      'name; qty',
      'import("fs")',
      '1e309',
    ];
    for (const expression of attacks) expect(() => compileComputedFields([...fields, { name: 'c', type: 'computed', expression }], builtins), expression).toThrow(ExpressionError);
    // Prototype names never resolve to object properties at runtime either.
    expect(() => parseExpression('__proto__')).not.toThrow();
    expect(run('coalesce(name, id)', { name: null, id: 'abc' })).toBe('abc');
  });

  it('enforces length, nesting depth and steps', () => {
    expect(compileError('1+'.repeat(300) + '1')).toMatch(/longer than 500/);
    expect(compileError('('.repeat(40) + '1' + ')'.repeat(40))).toMatch(/nested more than 32/);
    expect(compileError('!'.repeat(40) + 'active')).toMatch(/nested more than 32/);
    // The longest allowed flat expression evaluates within the step limit.
    expect(run('1' + '+1'.repeat(249))).toBe(250);
  });

  it('validates computed fields in model definitions, skips them in DDL and types them in generate:types', () => {
    const bad = ModelInputSchema.safeParse({ slug: 'p', label: 'P', fields: [{ name: 'a', label: 'A', type: 'computed', expression: 'b * 2' }] });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toMatch(/Unknown field "b"/);
    expect(ModelInputSchema.safeParse({ slug: 'p', label: 'P', fields: [{ name: 'a', label: 'A', type: 'computed', expression: '1', required: true }] }).success).toBe(false);
    expect(ModelInputSchema.safeParse({ slug: 'p', label: 'P', fields: [{ name: 'a', label: 'A', type: 'computed' }] }).success).toBe(false);
    expect(ModelInputSchema.safeParse({ slug: 'p', label: 'P', fields: [{ name: 'a', label: 'A', type: 'text', expression: '1' }] }).success).toBe(false);

    const model: ModelDefinition = {
      slug: 'p',
      label: 'P',
      publicRead: false,
      publishable: true,
      fields: [
        { id: '1', name: 'price', label: 'Price', type: 'number' },
        { id: '2', name: 'gross', label: 'Gross', type: 'computed', expression: 'price * 1.2' },
        { id: '3', name: 'label', label: 'Label', type: 'computed', expression: "concat(status, ': ', gross)" },
      ],
    };
    for (const dialect of ['sqlite', 'postgres', 'mysql'] as const) {
      const create = planModelChange(null, model, dialect).statements.join('\n');
      expect(create).not.toMatch(/gross|label/);
      expect(create).toMatch(/status.* NOT NULL DEFAULT 'draft'/);
      // Adding, renaming or removing a computed field needs no DDL.
      const next = { ...model, fields: [model.fields[0]!, { ...model.fields[1]!, name: 'brutto', expression: 'price * 1.25' }] };
      expect(planModelChange(model, next, dialect)).toEqual({ statements: [], destructive: [] });
    }
    const types = modelTypesSource([model]);
    expect(types).toContain('readonly gross: number | null;');
    expect(types).toContain('readonly label: string | null;');
    expect(types).toContain("status: 'draft' | 'published';");
  });
});
