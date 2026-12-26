import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// U40: Settings, Customise and Menus (U8) must ask before leaving with changes that are not saved.
describe('unsaved-changes guard on Settings and Customise', () => {
  for (const file of ['SettingsView.tsx', 'CustomiseView.tsx', 'MenusView.tsx']) {
    it(`${file} uses the guard and marks the page saved after saving`, () => {
      const src = readFileSync(new URL(`../../src/admin/views/${file}`, import.meta.url), 'utf8');
      expect(src).toContain("useUnsavedGuard");
      expect(src).toContain('guard.markSaved(');
    });
  }
});
