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

describe('term and search tools', () => {
  it('registers list_terms, search_content and create_term with the right kinds', async () => {
    const { getTool } = await import('../../src/server/services/ai/tool-registry.js');
    expect(getTool('list_terms')?.kind).toBe('read');
    expect(getTool('search_content')?.kind).toBe('read');
    const ct = getTool('create_term')!;
    expect(ct.kind).toBe('write');
    expect(ct.risk).toBe('low');
    expect(ct.reversible).toBe(true);
    expect(ct.snapshot && ct.restore).toBeTruthy();
  });
});

describe('routes, audit and SEO tools', () => {
  it('registers list_routes, get_audit_events (read) and update_seo_fields (reversible write)', async () => {
    const { getTool } = await import('../../src/server/services/ai/tool-registry.js');
    expect(getTool('list_routes')?.kind).toBe('read');
    expect(getTool('get_audit_events')?.kind).toBe('read');
    const t = getTool('update_seo_fields')!;
    expect(t.kind).toBe('write');
    expect(t.reversible).toBe(true);
    expect(t.snapshot && t.restore).toBeTruthy();
  });

  it('registers create_route as a medium-risk reversible write that needs approval', async () => {
    const { getTool } = await import('../../src/server/services/ai/tool-registry.js');
    const t = getTool('create_route')!;
    expect(t.kind).toBe('write');
    expect(t.risk).toBe('medium');
    expect(t.reversible).toBe(true);
    expect(t.lowRisk).toBeFalsy();
    expect(t.snapshot && t.restore).toBeTruthy();
  });
});
