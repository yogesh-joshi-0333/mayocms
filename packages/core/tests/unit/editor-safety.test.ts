import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { DesignBlock, UnknownBlock } from '../../src/admin/editor/custom-blocks.js';
import { canLoadBlock, protectBlocks, restoreBlocks } from '../../src/admin/editor/unknown-blocks.js';
import { unlistedIds } from '../../src/admin/views/ModelRecordsView.js';
import { isoToLocalInput } from '../../src/shared/local-datetime.js';

const schema = getSchema([StarterKit, DesignBlock, UnknownBlock]);
const roundTrip = (blocks: Array<Record<string, unknown>>) => {
  const doc = schema.nodeFromJSON({ type: 'doc', content: protectBlocks(blocks, (b) => canLoadBlock(schema, b)) });
  return restoreBlocks((doc.toJSON() as { content: Array<Record<string, unknown>> }).content);
};

describe('the editor never loses what it cannot show', () => {
  const paragraph = { type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] };

  it('keeps unknown blocks, also when they are nested or malformed', () => {
    const blocks = [
      paragraph,
      { type: 'rawHtml', attrs: { html: '<b>Plan</b>' } },
      { type: 'blockquote', content: [{ type: 'futureBlock', attrs: { a: [1, 2] } }] },
      { type: 'paragraph', content: [{ type: 'text', text: '' }] },
    ];
    expect(() => schema.nodeFromJSON({ type: 'doc', content: blocks })).toThrow(); // why the post used to open blank
    expect(roundTrip(blocks)).toEqual(blocks);
  });

  it('keeps the "full" layout of a visual design', () => {
    const [design] = roundTrip([{ type: 'design', attrs: { id: 'd1', html: '<p>x</p>', css: '', project: null, layout: 'full' } }]);
    expect((design!.attrs as { layout: string }).layout).toBe('full');
  });

  it('shows a stored date in local time, so saving it again does not move it', () => {
    for (const iso of ['2030-06-01T10:00:00.000Z', '2030-12-31T23:45:00.000Z']) {
      expect(new Date(isoToLocalInput(iso)).toISOString()).toBe(iso);
    }
    expect(isoToLocalInput(null)).toBe('');
    expect(isoToLocalInput('nonsense')).toBe('');
  });

  it('offers linked records that are not in the loaded options', () => {
    expect(unlistedIds(['5', '140'], [{ id: '5' }, { id: '7' }])).toEqual(['140']);
    expect(unlistedIds('140', [{ id: '5' }])).toEqual(['140']);
    expect(unlistedIds('', undefined)).toEqual([]);
  });
});
