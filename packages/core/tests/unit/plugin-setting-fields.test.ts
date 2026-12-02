import { describe, it, expect } from 'vitest';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';

const base = { slug: 'p', name: 'P', version: '1.0.0' };
const valid = (settings: unknown[]) => PluginManifestSchema.safeParse({ ...base, settings }).success;

describe('plugin manifest settings fields', () => {
  it('accepts well-formed fields', () => {
    expect(
      valid([
        { key: 'a', label: 'A', type: 'text', default: 'x' },
        { key: 'n', label: 'N', type: 'number', default: 3 },
        { key: 'b', label: 'B', type: 'boolean', default: false },
        { key: 's', label: 'S', type: 'select', options: ['x', 'y'], default: 'y' },
      ])
    ).toBe(true);
  });

  it('rejects duplicate keys', () => {
    expect(valid([{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'A2', type: 'text' }])).toBe(false);
  });

  it('rejects prototype-polluting keys', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(valid([{ key, label: 'K', type: 'text' }]), key).toBe(false);
    }
  });

  it('requires at least one option for select fields', () => {
    expect(valid([{ key: 's', label: 'S', type: 'select' }])).toBe(false);
    expect(valid([{ key: 's', label: 'S', type: 'select', options: [] }])).toBe(false);
  });

  it('requires the default to match the field type and options', () => {
    expect(valid([{ key: 'n', label: 'N', type: 'number', default: 'five' }])).toBe(false);
    expect(valid([{ key: 'b', label: 'B', type: 'boolean', default: 'true' }])).toBe(false);
    expect(valid([{ key: 't', label: 'T', type: 'text', default: 1 }])).toBe(false);
    expect(valid([{ key: 's', label: 'S', type: 'select', options: ['x'], default: 'z' }])).toBe(false);
  });
});
