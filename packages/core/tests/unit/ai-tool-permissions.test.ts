import { describe, expect, it } from 'vitest';
import '../../src/server/services/ai/builtin-tools.js';
import { listTools, prepareTool, ToolError, type AiTool, type ToolContext } from '../../src/server/services/ai/tool-registry.js';
import type { AuthenticatedUser } from '../../src/server/services/auth/auth-service.js';

// Any database use fails the test: a permission refusal must come before the tool reads or writes.
const noDb = new Proxy({}, { get: (_t, key) => { throw new Error(`database used before the permission check (${String(key)})`); } });

function ctxFor(permissions: string[], roleId = 'author'): ToolContext {
  const user: AuthenticatedUser = { id: 'u-test', username: 'u', email: 'u@example.test', displayName: 'U', avatarUrl: null, roleId, permissions };
  return { conn: noDb as never, db: noDb as never, user, siteDir: '/nonexistent', ai: true, via: 'mcp' };
}

/** Every permission string a built-in tool declares (the 'editor' pseudo-permission means a role check). */
const declared = [...new Set(listTools().map((t) => t.permission).filter((p): p is string => !!p && p !== 'editor'))];
/** settings:manage also grants the whole-site view (canViewWholeSiteUser), so it is left out of "every other permission". */
const othersThan = (perm: string | null) => declared.filter((p) => p !== perm && p !== 'settings:manage');

async function refusal(tool: AiTool, ctx: ToolContext): Promise<ToolError | null> {
  try {
    prepareTool(ctx, tool.name, {});
  } catch (e) {
    if (e instanceof ToolError && e.code === 'FORBIDDEN') return e;
    if (!(e instanceof ToolError && e.code === 'VALIDATION_ERROR')) throw e;
  }
  if (tool.kind === 'write' && tool.check) {
    try {
      await tool.check(ctx, {} as never);
    } catch (e) {
      if (e instanceof ToolError && e.code === 'FORBIDDEN') return e;
      throw e;
    }
  }
  return null;
}

describe('AI tool permission metadata matches enforcement', () => {
  it('declares some permissions to test', () => {
    expect(declared.length).toBeGreaterThan(2);
  });

  for (const tool of listTools().filter((t) => t.permission && t.permission !== 'editor')) {
    it(`${tool.name}: refused without ${tool.permission}, before any database use`, async () => {
      const others = othersThan(tool.permission);
      const err = await refusal(tool, ctxFor(others));
      expect(err, `${tool.name} ran for a user without ${tool.permission}`).toBeInstanceOf(ToolError);
      expect(err!.httpStatus).toBe(403);
    });

    it(`${tool.name}: the whole-tool check lets a user with ${tool.permission} through`, () => {
      expect(tool.deny?.(ctxFor([tool.permission!])) ?? null).toBeNull();
    });
  }

  for (const tool of listTools().filter((t) => t.permission === 'editor')) {
    it(`${tool.name}: editor-only tool refuses an author and allows an editor`, () => {
      expect(tool.deny?.(ctxFor(othersThan(null)))).toBeTruthy();
      expect(tool.deny?.(ctxFor([], 'editor')) ?? null).toBeNull();
    });
  }

  it('a tool listed for any signed-in user does not refuse a user with no permissions', () => {
    const wrong = listTools()
      .filter((t) => t.permission === null && t.deny?.(ctxFor([], 'subscriber')))
      .map((t) => t.name);
    expect(wrong, 'these tools list permission null but refuse a signed-in user; declare the permission').toEqual([]);
  });
});
