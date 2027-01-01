import { describe, expect, it } from 'vitest';
import { renameSignInMethod } from '../../src/admin/views/AccountSecurityView.js';

// Renaming an application password or passkey read the answer with res.json()
// and no catch: a proxy or server error page (HTML, not JSON) threw inside the
// click handler and the person saw nothing happen at all.
describe('renaming a sign-in method', () => {
  const answer = (ok: boolean, body: unknown) =>
    ({ ok, json: async () => body }) as Response;

  it('reports success and any warning', async () => {
    const fetchFn = async () => answer(true, { success: true, data: { warning: 'Heads up.' } });
    await expect(renameSignInMethod('passkeys', 'p1', 'Phone', fetchFn)).resolves.toEqual({ ok: true, warning: 'Heads up.' });
  });

  it('reports the server message when the rename is refused', async () => {
    const fetchFn = async () => answer(false, { success: false, error: { message: 'That name is taken.' } });
    await expect(renameSignInMethod('app-passwords', 'a1', 'Laptop', fetchFn)).resolves.toEqual({ ok: false, message: 'That name is taken.' });
  });

  it('explains a non-JSON answer instead of throwing', async () => {
    const fetchFn = async () =>
      ({ ok: false, json: async () => { throw new SyntaxError("Unexpected token '<', \"<html>\"... is not valid JSON"); } }) as unknown as Response;
    const result = await renameSignInMethod('passkeys', 'p1', 'Phone', fetchFn);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain('Could not rename it');
    expect(result.ok === false && result.message).not.toContain('Unexpected token');
  });

  it('explains a network failure instead of throwing', async () => {
    const fetchFn = async () => { throw new TypeError('Failed to fetch'); };
    const result = await renameSignInMethod('app-passwords', 'a1', 'Laptop', fetchFn);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.message).toContain('could not be reached');
  });
});
