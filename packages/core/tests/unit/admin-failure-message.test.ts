import { describe, expect, it } from 'vitest';
import { failureMessage } from '../../src/admin/ui.js';

describe('admin failureMessage', () => {
  it('uses the API error message', async () => {
    const res = new Response(JSON.stringify({ success: false, error: { message: 'Term is in use.' } }), { status: 409 });
    expect(await failureMessage(res, 'Failed.')).toBe('Term is in use.');
  });

  it('falls back when the body is not JSON (proxy page, empty body)', async () => {
    expect(await failureMessage(new Response('<html>502</html>', { status: 502 }), 'Failed to delete.')).toBe('Failed to delete.');
    expect(await failureMessage(new Response(null, { status: 500 }), 'Failed to delete.')).toBe('Failed to delete.');
  });

  it('falls back when the JSON has no usable message', async () => {
    expect(await failureMessage(new Response('{}', { status: 400 }), 'Nope.')).toBe('Nope.');
    expect(await failureMessage(new Response('null', { status: 400 }), 'Nope.')).toBe('Nope.');
    expect(await failureMessage(new Response('{"error":{"message":""}}', { status: 400 }), 'Nope.')).toBe('Nope.');
  });
});
