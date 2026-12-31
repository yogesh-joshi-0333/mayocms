import { describe, expect, it } from 'vitest';
import { fieldsToSave, freeKey, relabel } from '../../src/admin/views/FormsView.js';

const fresh = { key: 'new_field', label: 'New field', type: 'text' as const, required: false, autoKey: true };

describe('form editor fields', () => {
  it('keeps the key of a new field in step with its label while it is typed', () => {
    let fields = [{ key: 'where', label: 'Where', type: 'text' as const, required: true }, fresh];
    for (const typed of ['W', 'Wh', 'Where', 'Where to']) fields = relabel(fields, 1, typed);
    expect(fields[1]!.key).toBe('where_to');
    expect(relabel(fields, 1, 'Where')[1]!.key).toBe('where_2');
    // A saved field keeps its key: earlier answers are stored under it.
    expect(relabel(fields, 0, 'Place')[0]).toMatchObject({ key: 'where', label: 'Place' });
  });

  it('gives every new field its own key', () => {
    expect(freeKey('new_field', ['name', 'new_field', 'new_field_2'])).toBe('new_field_3');
  });

  it('sends the typed choices as a list and nothing the server does not know', () => {
    const [dropdown, text] = fieldsToSave([{ ...fresh, type: 'select', choices: 'Small, Medium,, Large ' }, { ...fresh, options: ['old'] }]);
    expect(dropdown).toEqual({ key: 'new_field', label: 'New field', type: 'select', required: false, options: ['Small', 'Medium', 'Large'] });
    expect(text).toEqual({ key: 'new_field', label: 'New field', type: 'text', required: false });
  });
});
