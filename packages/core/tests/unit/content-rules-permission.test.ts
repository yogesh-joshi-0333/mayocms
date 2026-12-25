import { describe, expect, it } from 'vitest';
import { canMutatePost } from '../../src/server/services/content/content-rules.js';

// AUTH-RBAC-002: edit-any-post follows the permission, not the role id.
describe('canMutatePost', () => {
  it('lets a custom role with posts:edit-others edit anyone’s post', () => {
    expect(canMutatePost({ id: 'u1', roleId: 'custom', permissions: ['posts:edit-others'] }, 'u2')).toBe(true);
  });
  it('limits an editor-named role without the permission to its own posts', () => {
    const u = { id: 'u1', roleId: 'editor', permissions: ['posts:update'] };
    expect(canMutatePost(u, 'u2')).toBe(false);
    expect(canMutatePost(u, 'u1')).toBe(true);
  });
  it('keeps super-admin unrestricted', () => {
    expect(canMutatePost({ id: 'u1', roleId: 'super-admin', permissions: [] }, 'u2')).toBe(true);
  });
});
