import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Lane D task 116: description fallback chain.
describe('description fallback chain (116)', () => {
  it('single post leaves the last steps to the layout (body text, then tagline)', () => {
    // Passing the tagline here would defeat ThemeLayout's body-derived
    // mayoDescription step: seoDescription -> excerpt -> body -> tagline.
    const single = readFileSync(join(process.cwd(), 'themes/default/templates/SinglePostTemplate.astro'), 'utf8');
    expect(single).toContain('description={post.seoDescription || post.excerpt || undefined}');
  });
});
