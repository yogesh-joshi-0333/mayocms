import { describe, expect, it } from 'vitest';
import '../../src/server/services/ai/builtin-tools.js';
import { effectiveMode } from '../../src/server/services/ai/ai-gateway.js';
import { getTool, listTools } from '../../src/server/services/ai/tool-registry.js';

/**
 * The approval boundary (docs/extension-api.md, AI policy): under `direct`,
 * only draft `create_post`/`update_post` run at once. Publishing, any change
 * to live content and every other write tool still become proposals a human
 * approves. `lowRisk` is the switch the gateway trusts, so pin who may set it.
 */
describe('AI approval boundary', () => {
  it('only create_post and update_post may ever write directly under the direct policy', () => {
    const direct = listTools()
      .filter((t) => t.kind === 'write' && t.lowRisk)
      .map((t) => t.name)
      .sort();
    expect(direct).toEqual(['create_post', 'update_post']);
  });

  it('create_term and update_seo_fields need approval (they change what visitors see)', () => {
    expect(getTool('create_term')?.lowRisk).toBeFalsy();
    expect(getTool('update_seo_fields')?.lowRisk).toBeFalsy();
  });

  it('create_post is direct only for a draft, never for publishing or scheduling', async () => {
    const tool = getTool('create_post')!;
    const lowRisk = tool.lowRisk as (ctx: never, input: { status: string }) => boolean;
    expect(lowRisk(undefined as never, { status: 'draft' })).toBe(true);
    expect(lowRisk(undefined as never, { status: 'published' })).toBe(false);
    expect(lowRisk(undefined as never, { status: 'scheduled' })).toBe(false);
  });

  it('a role policy can only be stricter than the site policy, never looser', () => {
    expect(effectiveMode({ site: 'direct', roles: { editor: 'read' } }, 'editor')).toBe('read');
    expect(effectiveMode({ site: 'read', roles: { editor: 'direct' } }, 'editor')).toBe('read');
    expect(effectiveMode({ site: 'off', roles: { editor: 'direct' } }, 'editor')).toBe('off');
    expect(effectiveMode({ site: 'proposals', roles: {} }, 'editor')).toBe('proposals');
  });

  it('a damaged policy reads as off, never as a guess', () => {
    expect(effectiveMode({ site: 'direct', roles: { editor: 'bogus' as never } }, 'editor')).toBe('off');
    expect(effectiveMode({ site: 'bogus' as never, roles: {} }, 'editor')).toBe('off');
    expect(effectiveMode(null as never, 'editor')).toBe('off');
  });
});
