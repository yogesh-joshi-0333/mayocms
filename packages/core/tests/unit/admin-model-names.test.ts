import { describe, expect, it } from 'vitest';
import { followLabel, toIdentifier } from '../../src/admin/views/ModelsView';

describe('short names in the model form', () => {
  it('makes a valid short name from a label', () => {
    expect(toIdentifier('Paint colour')).toBe('paint_colour');
    expect(toIdentifier('  2nd Café — size! ')).toBe('nd_cafe_size');
    expect(toIdentifier('!!!')).toBe('');
    expect(toIdentifier(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
  });
  it('follows the label until someone types their own', () => {
    expect(followLabel('', '', 'P')).toBe('p');
    expect(followLabel('plant', 'Plant', 'Plant pot')).toBe('plant_pot');
    expect(followLabel('mine', 'Plant', 'Plant pot')).toBe('mine');
  });
});
