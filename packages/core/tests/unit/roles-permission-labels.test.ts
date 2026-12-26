import { describe, expect, it } from 'vitest';
import { PERMISSION_GROUPS } from '../../src/admin/components/RolesSection.js';
import { DEFAULT_PERMISSIONS } from '../../src/server/services/installer/seeder.js';

// U39: every permission the server knows must have a tick box with a plain name in "Create Custom Role".
describe('custom role permission list', () => {
  it('has a label for every server permission', () => {
    const shown = new Set(PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.id)));
    const missing = DEFAULT_PERMISSIONS.map((p) => p.id).filter((id) => !shown.has(id));
    expect(missing).toEqual([]);
  });
});
