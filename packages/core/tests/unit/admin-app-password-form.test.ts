import { describe, expect, it } from 'vitest';
import { appPasswordRequest } from '../../src/admin/views/AccountSecurityView';
import { permissionLabel } from '../../src/admin/components/RolesSection';

describe('application password form', () => {
  it('sends the ticked permissions and the expiry', () => {
    expect(appPasswordRequest({ name: ' Zapier ', password: 'pw', expiry: '30', bearer: false, scopes: ['posts:read'] })).toEqual({
      url: '/api/v1/auth/app-passwords',
      body: { name: 'Zapier', password: 'pw', expiresInDays: 30, scopes: ['posts:read'] },
    });
  });
  it('leaves both out for a full-access password that never expires', () => {
    expect(appPasswordRequest({ name: 'Zapier', password: 'pw', expiry: '', bearer: false, scopes: [] }).body).toEqual({ name: 'Zapier', password: 'pw' });
  });
  it('sends a bearer token request to its own address', () => {
    expect(appPasswordRequest({ name: 'x', password: 'pw', expiry: '90', bearer: true, scopes: ['posts:read'] }).url).toBe('/api/v1/auth/api-tokens');
  });
  it('names permissions in words', () => {
    expect(permissionLabel('posts:read')).toBe('Read posts & pages');
    expect(permissionLabel('model:plant:read')).toBe('plant records: read');
  });
});
