import { describe, expect, it } from 'vitest';
import '../../src/server/services/ai/builtin-tools.js';
import { defineTool, describeTool, listTools, registerTool, toolAnnotations } from '../../src/server/services/ai/tool-registry.js';
import { MCP_TOOLS } from '../../src/server/services/ai/mcp-catalog.js';
import { z } from 'zod';

describe('AI tool risk classes and MCP annotations', () => {
  it('every tools/list entry carries annotations and a risk', () => {
    expect(MCP_TOOLS.length).toBeGreaterThan(5);
    for (const t of MCP_TOOLS) {
      expect(typeof t.annotations.readOnlyHint).toBe('boolean');
      expect(typeof t.annotations.destructiveHint).toBe('boolean');
      expect(typeof t.annotations.idempotentHint).toBe('boolean');
      expect(['low', 'medium', 'high']).toContain(t._meta['mayo/risk']);
    }
  });
  it('reads are readOnly; every write tool declares risk, reversible, snapshot and restore', () => {
    for (const t of listTools()) {
      const a = toolAnnotations(t);
      if (t.kind === 'read') expect(a.readOnlyHint).toBe(true);
      else {
        expect(a.readOnlyHint).toBe(false);
        expect(t.risk).toBeDefined();
        expect(typeof t.reversible).toBe('boolean');
        expect(t.snapshot && t.restore).toBeTruthy();
      }
      expect(describeTool(t).annotations).toEqual(a);
    }
  });
  it('rejects a write tool without snapshot/undo or risk', () => {
    const base = { description: 'x', kind: 'write' as const, permission: null, input: z.object({}), output: z.unknown(), run: async () => 1 };
    expect(() => registerTool(defineTool({ ...base, name: 'bad_a' }) as never)).toThrow(/risk and reversible/);
    expect(() => registerTool(defineTool({ ...base, name: 'bad_b', risk: 'low', reversible: true }) as never)).toThrow(/snapshot/);
  });
});
