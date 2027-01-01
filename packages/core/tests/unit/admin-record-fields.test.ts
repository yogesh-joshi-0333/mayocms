import { describe, expect, it } from 'vitest';
import { editorKeeps } from '../../src/admin/components/RichTextInput.js';
import { rowsToSave, toInput } from '../../src/admin/views/ModelRecordsView.js';
import { typedColumns } from '../../src/admin/views/ModelsView.js';

describe('fields of a model record', () => {
  it('makes columns of what was typed and keeps the ones that exist', () => {
    const existing = [{ name: 'price', label: 'Price', type: 'number' as const, required: true }];
    expect(typedColumns(' Day, Price,, Start time, Day', existing)).toEqual([
      { name: 'day', label: 'Day', type: 'text' },
      existing[0],
      { name: 'start_time', label: 'Start time', type: 'text' },
    ]);
  });

  it('saves rows with numbers as numbers and without the empty ones', () => {
    const columns = [
      { name: 'day', label: 'Day', type: 'text' as const },
      { name: 'seats', label: 'Seats', type: 'number' as const },
      { name: 'full', label: 'Full', type: 'boolean' as const },
    ];
    expect(rowsToSave(columns, [{ day: 'Mon', seats: '12' }, {}, { day: '', seats: '', full: false }, { seats: '0' }])).toEqual([
      { day: 'Mon', seats: 12, full: false },
      { day: null, seats: 0, full: false },
    ]);
    expect(toInput({ type: 'repeater' }, null)).toEqual([]);
  });

  it('opens text in the small editor only when nothing would be lost', () => {
    expect(editorKeeps('')).toBe(true);
    expect(editorKeeps('<p>One <strong>two</strong></p><ul><li><p>a</p></li></ul><table><tbody><tr><td>x</td></tr></tbody></table>')).toBe(true);
    for (const html of ['<h1>Big</h1>', '<details><summary>More</summary></details>', '<p>x<sup>1</sup></p>', '<SPAN>x</SPAN>']) expect(editorKeeps(html), html).toBe(false);
  });
});
