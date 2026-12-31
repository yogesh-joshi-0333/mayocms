import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { reservedPluginSlugMessage } from '../../src/server/services/plugins/plugin-reserved.js';
import { allowVisitor, releaseVisitor, usesVisitor, visitorCookie, visitorIdFor } from '../../src/server/services/plugins/plugin-visitor.js';
import {
  canViewWholeSiteUser,
  describeTool,
  getTool,
  prepareTool,
  registerTool,
  toolInputSchema,
  userHas,
  type ToolContext,
} from '../../src/server/services/ai/tool-registry.js';
import { MCP_PROMPTS, MCP_RESOURCES, MCP_TOOLS } from '../../src/server/services/ai/mcp-catalog.js';
import { collectInternalHrefs } from '../../src/server/services/ai/mcp-analysis.js';
import { checkJsonSize } from '../../src/server/services/shared/json-size.js';
import { unsafePatternReason } from '../../src/server/services/schema/safe-pattern.js';
import { plainValidationMessage } from '../../src/server/http/validation-message.js';

const ctx = { user: { id: 'u1', roleId: 'author', permissions: [] } } as unknown as ToolContext;

describe('core round-21 plugin/API17 strictness', () => {
  it('reserved plugin slugs cannot be disguised by case, padding or full-width letters', () => {
    expect(reservedPluginSlugMessage('auth')).toContain('"auth"');
    expect(reservedPluginSlugMessage(' Auth ')).toContain('"auth"');
    expect(reservedPluginSlugMessage('ａｕｔｈ')).toContain('"auth"');
    expect(reservedPluginSlugMessage('my-shop')).toBeNull();
    expect(reservedPluginSlugMessage(undefined as never)).toBeTruthy();
    expect(reservedPluginSlugMessage(42 as never)).toBeTruthy();
  });

  it('visitor ids need a real plugin slug and one unambiguous cookie', () => {
    const value = 'a'.repeat(32);
    allowVisitor('r21-shop');
    try {
      expect(usesVisitor('r21-shop')).toBe(true);
      expect(visitorCookie(`other=1; mayo_visitor=${value}`)).toBe(value);
      expect(visitorIdFor('r21-shop', `mayo_visitor=${value}`)).toMatch(/^[a-f0-9]{32}$/);
      // A second cookie with the same name (e.g. set for another path) makes the value ambiguous.
      expect(visitorCookie(`mayo_visitor=${value}; mayo_visitor=${'b'.repeat(32)}`)).toBeNull();
      expect(visitorCookie(`mayo_visitor=${value}extra`)).toBeNull();
      expect(visitorCookie(`mayo_visitor=${'A'.repeat(32)}`)).toBeNull();
      expect(visitorCookie('x'.repeat(20_000))).toBeNull();
      expect(visitorIdFor('r21-shop', `mayo_visitor=${value}; mayo_visitor=${value}`)).toBeNull();
    } finally {
      releaseVisitor('r21-shop');
    }
    for (const bad of ['', 'a/b', 'a b', '-lead', 'x'.repeat(101), 42, null]) {
      allowVisitor(bad as never);
      expect(usesVisitor(bad as never)).toBe(false);
      expect(visitorIdFor(bad as never, `mayo_visitor=${value}`)).toBeNull();
    }
  });

  it('tool registration refuses damaged definitions instead of listing them', () => {
    const base = { description: 'x', kind: 'read' as const, permission: null, input: z.object({}), output: z.unknown(), run: async () => 1 };
    const bad: Array<[string, Record<string, unknown>]> = [
      ['Bad Name', {}],
      ['r21_bad_kind', { kind: 'delete' }],
      ['r21_bad_desc', { description: '  ' }],
      ['r21_bad_perm', { permission: 'everything' }],
      ['r21_bad_input', { input: {} }],
      ['r21_bad_run', { run: 'yes' }],
      ['r21_bad_schema', { inputSchema: [] }],
    ];
    for (const [name, over] of bad) {
      expect(() => registerTool({ ...base, name, ...over } as never), name).toThrow();
      expect(getTool(name)).toBeUndefined();
    }
    const write = { ...base, kind: 'write' as const, reversible: true, snapshot: async () => ({ target: 'x', state: null }), restore: async () => {} };
    expect(() => registerTool({ ...write, name: 'r21_bad_risk', risk: 'extreme' } as never)).toThrow(/risk/);
    expect(() => registerTool({ ...write, name: 'r21_bad_backup', risk: 'low', backup: 'everything' } as never)).toThrow(/backup/);
    expect(getTool(42 as never)).toBeUndefined();
  });

  it('registered tools and their schemas cannot be rewritten by a caller', () => {
    registerTool({
      name: 'r21_echo',
      description: 'echo',
      kind: 'read',
      permission: null,
      input: z.object({ title: z.string().optional() }),
      output: z.unknown(),
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      run: async () => 1,
    } as never);
    const tool = getTool('r21_echo')!;
    expect(Object.isFrozen(tool)).toBe(true);
    const schema = toolInputSchema(tool) as { properties: Record<string, unknown> };
    schema.properties.injected = { type: 'string' };
    expect(toolInputSchema(tool)).not.toHaveProperty('properties.injected');
    const described = describeTool(tool) as { inputSchema: { properties: Record<string, unknown> } };
    described.inputSchema.properties.injected = { type: 'string' };
    expect(describeTool(tool)).not.toHaveProperty('inputSchema.properties.injected');
  });

  it('tool calls fail closed on damaged users and non-object arguments', () => {
    expect(userHas({ roleId: 'author', permissions: 'settings:manage' } as never, 'settings:manage')).toBe(false);
    expect(userHas({ roleId: 'author', permissions: [42] } as never, 'settings:manage')).toBe(false);
    expect(userHas({ roleId: 'author', permissions: ['settings:manage'] } as never, 'settings:manage')).toBe(true);
    expect(canViewWholeSiteUser({ roleId: 'author', permissions: 'settings:manage' } as never)).toBe(false);
    expect(canViewWholeSiteUser(null as never)).toBe(false);
    for (const raw of [[], 'title', 42, true]) {
      expect(() => prepareTool(ctx, 'r21_echo', raw), String(raw)).toThrow(/object/);
    }
    try {
      prepareTool(ctx, 'r21_echo', { 'bad\nkey': 1 });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain('\n');
      expect((e as Error).message).toContain('bad?key');
    }
  });

  it('the MCP catalogue cannot be edited in place (editor-only flags included)', () => {
    expect(Object.isFrozen(MCP_TOOLS)).toBe(true);
    expect(Object.isFrozen(MCP_TOOLS[0])).toBe(true);
    expect(Object.isFrozen(MCP_RESOURCES)).toBe(true);
    expect(Object.isFrozen(MCP_RESOURCES[0])).toBe(true);
    expect(MCP_RESOURCES[0]!.editorOnly).toBe(true);
    expect(Object.isFrozen(MCP_PROMPTS)).toBe(true);
    expect(Object.isFrozen(MCP_PROMPTS[0]!.arguments)).toBe(true);
  });

  it('internal-link collection survives cycles and caps its work', () => {
    const cyclic: Record<string, unknown> = { type: 'link', attrs: { href: '/about' } };
    cyclic.content = [cyclic];
    const hrefs: string[] = [];
    collectInternalHrefs([cyclic], hrefs);
    expect(hrefs).toEqual(['/about']);
    const many = Array.from({ length: 6000 }, (_, i) => ({ type: 'link', attrs: { href: `/p${i}` } }));
    const capped: string[] = [];
    collectInternalHrefs(many, capped);
    expect(capped.length).toBeLessThanOrEqual(5000);
  });

  it('JSON size checks refuse values JSON would silently drop or reshape', () => {
    expect(checkJsonSize({ a: [1, 'x', null] }, {})).toMatchObject({ ok: true });
    expect(checkJsonSize(Object.create(null), {})).toMatchObject({ ok: true });
    for (const bad of [new Map([['a', 1]]), new Set([1]), /x/, new String('ab'), new Number(5), new Boolean(true), new Uint8Array([1])]) {
      expect(checkJsonSize({ v: bad }, {}), String(bad)).toEqual({ ok: false, reason: 'unsupported' });
    }
    expect(checkJsonSize({ a: 1 }, { maxBytes: Number.NaN })).toEqual({ ok: false, reason: 'unsupported' });
    expect(checkJsonSize({ a: 1 }, { maxChars: -1 })).toEqual({ ok: false, reason: 'unsupported' });
    expect(checkJsonSize({ a: 1 }, { maxDepth: Number.NaN })).toEqual({ ok: false, reason: 'unsupported' });
  });

  it('field patterns refuse optional atoms inside a repeated group and long optional runs', () => {
    for (const bad of ['^(a?)+$', '(a{0,1})+$', '((a?))+$', '([a-z]?)*x', '(a??)+', '(?:a?b?)+$', `${'a?'.repeat(20)}b`]) {
      expect(unsafePatternReason(bad), bad).toBeTruthy();
    }
    for (const good of ['^(https?://)?[\\w.-]+$', '^(\\+?\\d{1,3})?[\\d ]{6,14}$', '^(ab)+$', '^[A-Z]{3}-\\d+$', '^a?b?c?$']) {
      expect(unsafePatternReason(good), good).toBeNull();
    }
    expect(unsafePatternReason(42 as never)).toBeTruthy();
  });

  it('plain validation messages name the real problem and never echo control characters', () => {
    const schema = z.object({ username: z.string(), tags: z.array(z.string()).min(2), age: z.number().min(5) }).strict();
    const first = (input: unknown) => {
      const r = schema.safeParse(input);
      return r.success ? '' : plainValidationMessage(r.error.issues, 'fallback');
    };
    expect(first({ tags: ['a', 'b'], age: 9 })).toBe('Username is required.');
    expect(first({ username: 42, tags: ['a', 'b'], age: 9 })).toBe('Username must be text.');
    expect(first({ username: 'a', tags: ['a'], age: 9 })).toBe('Tags must have at least 2 items.');
    expect(first({ username: 'a', tags: ['a', 'b'], age: 3 })).toBe('Age must be at least 5.');
    const echoed = first({ username: 'a', tags: ['a', 'b'], age: 9, 'bad\nkey': 1 });
    expect(echoed).not.toContain('\n');
    expect(echoed.length).toBeLessThanOrEqual(200);
    expect(plainValidationMessage(undefined as never, 'fallback')).toBe('fallback');
    expect(plainValidationMessage([{ code: 'custom', path: [], message: 'x'.repeat(500) }] as never, 'fallback').length).toBeLessThanOrEqual(200);
  });
});
