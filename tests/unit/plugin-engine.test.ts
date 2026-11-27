import { describe, it, expect, beforeEach } from 'vitest';
import { PluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('TASK-601: PluginEngine Event Bus & Filters', () => {
  let engine: PluginEngine;

  beforeEach(() => {
    engine = new PluginEngine();
    engine.setLogger({ warn: () => {}, error: () => {} });
  });

  it('executes action hooks in priority order and isolates errors', async () => {
    const order: string[] = [];

    engine.hooks.on('post:save', () => {
      order.push('low-priority-20');
    }, 20, 'plugin-b');

    engine.hooks.on('post:save', () => {
      throw new Error('Broken plugin!');
    }, 10, 'broken-plugin');

    engine.hooks.on('post:save', () => {
      order.push('high-priority-5');
    }, 5, 'plugin-a');

    await engine.hooks.emit('post:save', { id: '123' });

    expect(order).toEqual(['high-priority-5', 'low-priority-20']);
  });

  it('chains filter transformations in priority order and isolates filter errors', async () => {
    engine.filters.on<string>('post:title', (val) => `${val} [Suffix]`, 20, 'plugin-b');
    engine.filters.on<string>('post:title', () => {
      throw new Error('Filter crash');
    }, 10, 'broken-plugin');
    engine.filters.on<string>('post:title', (val) => `[Prefix] ${val}`, 5, 'plugin-a');

    const result = await engine.filters.apply('post:title', 'Hello World');
    expect(result).toBe('[Prefix] Hello World [Suffix]');
  });
});
