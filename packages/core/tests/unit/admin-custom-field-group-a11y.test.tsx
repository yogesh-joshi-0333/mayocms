import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CustomFieldInput } from '../../src/admin/components/CustomFieldInput.js';
import type { CustomFieldDefinition } from '../../src/admin/types.js';

const field = (fieldType: CustomFieldDefinition['fieldType'], optionsJson: string): CustomFieldDefinition => ({
  id: 'f1',
  postTypeId: 'pt1',
  fieldKey: 'colours',
  fieldLabel: 'Colours',
  fieldType,
  isRequired: false,
  optionsJson,
  defaultValue: null,
  sortOrder: 0,
});

const render = (f: CustomFieldDefinition, value: unknown) =>
  renderToStaticMarkup(createElement(CustomFieldInput, { field: f, value, onChange: () => {}, onBrowseMedia: () => {} }));

// Grouped custom fields have no single control for a <label for>, so the editor's visible
// label (id "cf-<key>-label") must name the group instead.
describe('grouped custom fields are named by their visible label', () => {
  it('multiselect checkboxes are a labelled group', () => {
    expect(render(field('multiselect', '["red","blue"]'), [])).toMatch(/<div[^>]*role="group"[^>]*aria-labelledby="cf-colours-label"/);
  });

  it('repeater rows are a labelled group', () => {
    expect(render(field('repeater', '["name"]'), [{ name: 'a' }])).toMatch(/<div[^>]*role="group"[^>]*aria-labelledby="cf-colours-label"/);
  });
});
