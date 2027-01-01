import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEGAL_TEMPLATES } from '../../src/server/services/content/legal-templates.js';

// Task 199: the starter texts the admin inserts and the ones shown on the
// docs site are the same words, so neither copy can drift from the other.
const repo = resolve(import.meta.dirname, '../../../..');
const page = readFileSync(
  join(repo, 'docs', 'site', 'src', 'content', 'docs', 'guides', 'legal-templates.mdx'),
  'utf8',
);

describe('legal starter texts', () => {
  it('are the three expected pages', () => {
    expect(LEGAL_TEMPLATES.map((t) => t.slug)).toEqual(['privacy-policy', 'terms-of-use', 'returns-and-refunds']);
  });

  it('match the docs page word for word (after the title line)', () => {
    const blocks = [...page.matchAll(/```md\n([\s\S]*?)```/g)].map((m) =>
      m[1]!.replace(/^# .*\n\n/, '').replace(/\n$/, ''),
    );
    expect(blocks).toEqual(LEGAL_TEMPLATES.map((t) => t.markdown));
  });

  it('keep their placeholders and lawyer warning', () => {
    for (const t of LEGAL_TEMPLATES) {
      expect(t.markdown).toContain('[SITE NAME]');
      expect(t.markdown).toContain('[DATE]');
    }
    expect(page).toContain('not legal advice');
    expect(page).toContain('draft');
  });

  it('name every cookie Mayo core sets, including consent categories', () => {
    // consent.ts sets mayo_consent_categories alongside mayo_consent; a
    // starter privacy policy that omits it understates what the site stores.
    for (const cookie of ['mayo_session', 'mayo_consent', 'mayo_consent_categories', 'mayo_pw_', 'mayo_visitor']) {
      expect(page, cookie).toContain(cookie);
      expect(LEGAL_TEMPLATES[0]!.markdown, cookie).toContain(cookie);
    }
  });
});
