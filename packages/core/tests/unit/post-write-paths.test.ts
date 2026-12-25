import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../../src/server');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Every API path that lets a caller choose a post's status must go through the
// shared rules in content-rules.ts (transition table + role checks), so REST,
// wp-v2 and AI tools cannot drift apart (#46).
describe('post write paths share content-rules', () => {
  for (const file of ['routes/content-dynamic.ts', 'routes/wp-v2.ts', 'services/ai/builtin-tools.ts']) {
    it(`${file} checks status changes with checkStatusChange`, () => {
      const src = read(file);
      expect(src).toContain("content-rules.js");
      expect(src).toMatch(/checkStatusChange\(/);
      expect(src).toMatch(/can(SavePostStatus|Publish)\(/);
    });
  }
  it('plugin-created posts are always drafts', () => {
    expect(read('services/plugins/plugin-posts.ts')).toMatch(/status: 'draft' as const/);
  });
});
