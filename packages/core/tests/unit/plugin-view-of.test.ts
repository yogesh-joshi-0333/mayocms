import { describe, it, expect } from 'vitest';
import { pluginViewOf } from '../../src/server/services/themes/route-resolver.js';
import type { PublicPostDTO } from '../../src/server/services/content/public-content-service.js';

const post = (blocks: Array<Record<string, unknown>>) => ({ contentBlocks: blocks }) as unknown as PublicPostDTO;

describe('pluginViewOf', () => {
  it('returns the type and view of a pluginForm block', () => {
    const view = { type: 'cart', data: {} };
    expect(pluginViewOf(post([{ type: 'rawHtml', attrs: { html: '' } }, { type: 'pluginForm', attrs: { plugin: 'shop', view } }]))).toEqual({ type: 'cart', view });
  });
  it('is null for html pages and forms', () => {
    expect(pluginViewOf(post([{ type: 'rawHtml', attrs: { html: '<p>x</p>' } }]))).toBeNull();
    expect(pluginViewOf(post([{ type: 'pluginForm', attrs: { plugin: 'forms', form: {} } }]))).toBeNull();
  });
  it('refuses a type that is not a plain template name (no path parts)', () => {
    expect(pluginViewOf(post([{ type: 'pluginForm', attrs: { view: { type: '../../x' } } }]))).toBeNull();
    expect(pluginViewOf(post([{ type: 'pluginForm', attrs: { view: { type: 'Cart' } } }]))).toBeNull();
  });
});
