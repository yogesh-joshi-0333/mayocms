import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const view = readFileSync(resolve(__dirname, '../../src/admin/views/RedirectsView.tsx'), 'utf8');

describe('admin redirects: 307/308/410 and the 404 log (#118)', () => {
  it('offers every status code the server accepts', () => {
    for (const code of [301, 302, 307, 308, 410]) {
      expect(view).toContain(`value: ${code}, label: '${code} —`);
    }
    expect(view).toContain('410 — Gone');
  });

  it('offers regex rules with the capture example (task 118)', () => {
    expect(view).toContain('Regular expression');
    expect(view).toContain('^/old/(.*)$');
    expect(view).toContain('isRegex');
  });

  it('shows the most-hit missing pages with a create-redirect action', () => {
    expect(view).toContain('/api/v1/redirects/not-found');
    expect(view).toContain('Missing pages');
    expect(view).toContain('Create redirect');
  });
});
