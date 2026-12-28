import { describe, it, expect } from 'vitest';
import { validateContentBlocks } from '../../src/server/services/content/block-validator.js';

describe('validateContentBlocks', () => {
  it('accepts the null attributes TipTap writes for unset optional values', () => {
    const blocks = [
      { type: 'image', attrs: { src: '/uploads/a.png', alt: null, title: null, width: null, height: null } },
      { type: 'hero', attrs: { title: 'Hi', subtitle: null, ctaLabel: null, ctaUrl: null } },
      { type: 'callout', attrs: { variant: null, title: null } },
      { type: 'form', attrs: { formSlug: null } },
      { type: 'button', attrs: { label: null, url: null, style: null } },
      { type: 'columns', attrs: { columns: null, items: null } },
      { type: 'gallery', attrs: { images: [{ url: '/uploads/b.png', alt: null }] } },
    ];
    expect(validateContentBlocks(blocks)).toEqual({ valid: true });
  });

  it('still rejects wrong types and unsafe button URLs', () => {
    expect(validateContentBlocks([{ type: 'image', attrs: { alt: 5 } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'button', attrs: { url: 'javascript:alert(1)' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'button', attrs: { url: ' JavaScript:alert(1)' } }]).valid).toBe(false);
    expect(validateContentBlocks([{ type: 'button', attrs: { url: '/about' } }]).valid).toBe(true);
    expect(validateContentBlocks([{ type: 'button', attrs: { url: 'https://example.com' } }]).valid).toBe(true);
  });

  it('rejects documents nested too deeply or with too many nodes instead of overflowing the stack', () => {
    type N = { type: string; content?: N[] };
    let deep: N = { type: 'paragraph' };
    for (let i = 0; i < 20_000; i++) deep = { type: 'blockquote', content: [deep] };
    const deepResult = validateContentBlocks([deep]);
    expect(deepResult.valid).toBe(false);

    const wide = Array.from({ length: 6000 }, () => ({ type: 'paragraph' }));
    expect(validateContentBlocks(wide).valid).toBe(false);
  });
});

describe('deeply nested values outside content', () => {
  const nest = (depth: number): Record<string, unknown> => {
    let v: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < depth; i++) v = { a: v };
    return v;
  };

  it('rejects a deeply nested design project instead of overflowing in JSON.stringify', () => {
    const blocks = [{ type: 'design', attrs: { id: 'd1', html: '<p>x</p>', project: nest(20_000) } }];
    expect(validateContentBlocks(blocks).valid).toBe(false);
  });

  it('rejects deeply nested unknown attributes and marks', () => {
    expect(validateContentBlocks([{ type: 'paragraph', attrs: { extra: nest(20_000) } }]).valid).toBe(false);
    expect(
      validateContentBlocks([{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: nest(20_000) }] }] }]).valid
    ).toBe(false);
  });

  it('rejects circular structures instead of throwing', () => {
    const cyclic: Record<string, unknown> = { type: 'paragraph' };
    cyclic.self = cyclic;
    expect(validateContentBlocks([cyclic]).valid).toBe(false);
  });

  it('still accepts moderately nested design projects', () => {
    const blocks = [{ type: 'design', attrs: { id: 'd1', html: '<p>x</p>', project: nest(40) } }];
    expect(validateContentBlocks(blocks)).toEqual({ valid: true });
  });
});

describe('size cap (#46)', () => {
  it('rejects blocks over the serialized size cap with tooLarge', async () => {
    const { validateContentBlocks, MAX_BLOCKS_BYTES } = await import('../../src/server/services/content/block-validator.js');
    const r = validateContentBlocks([{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(MAX_BLOCKS_BYTES) }] }]);
    expect(r.valid).toBe(false);
    expect((r as { tooLarge?: boolean }).tooLarge).toBe(true);
  });
});

describe('checkJsonSize', () => {
  it('measures exactly what JSON.stringify would write', async () => {
    const { checkJsonSize } = await import('../../src/server/services/shared/json-size.js');
    const values: unknown[] = [
      null,
      true,
      false,
      0,
      -0,
      1.5e300,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '',
      'plain',
      'quote " backslash \\ newline \n tab \t control \u0001',
      'é € 😀 lone \ud800 surrogate',
      [],
      [1, 'two', null, undefined, [true]],
      {},
      { a: 1, 'é key': ['😀', { b: undefined, c: null }] },
    ];
    for (const value of values) {
      const text = JSON.stringify(value);
      expect(checkJsonSize(value, {})).toEqual({ ok: true, chars: text.length, bytes: Buffer.byteLength(text) });
    }
  });

  it('reports the reason a value is refused', async () => {
    const { checkJsonSize } = await import('../../src/server/services/shared/json-size.js');
    expect(checkJsonSize('x'.repeat(100), { maxChars: 50 })).toEqual({ ok: false, reason: 'too-large' });
    expect(checkJsonSize({ a: { b: { c: 1 } } }, { maxDepth: 2 })).toEqual({ ok: false, reason: 'too-deep' });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(checkJsonSize(cyclic, {})).toEqual({ ok: false, reason: 'circular' });
    expect(checkJsonSize({ n: 10n }, {})).toEqual({ ok: false, reason: 'unsupported' });
  });
});
