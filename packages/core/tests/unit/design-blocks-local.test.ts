import { expect, it } from 'vitest';
import { BLOCKS } from '../../src/admin/editor/DesignEditor';
import { renderDesignBlock } from '../../src/server/services/content/design-sanitizer.js';

it('sample blocks ask no other site for anything, and their pictures survive the clean-up', () => {
  const html = BLOCKS.map((b) => (typeof b.content === 'string' ? b.content : '')).join('');
  expect(html).not.toMatch(/https?:\/\//);
  const team = BLOCKS.find((b) => b.id === 'team')!.content as string;
  expect(renderDesignBlock({ id: 't', html: team, css: '' }).match(/src="data:image\/webp/g)).toHaveLength(3);
});
