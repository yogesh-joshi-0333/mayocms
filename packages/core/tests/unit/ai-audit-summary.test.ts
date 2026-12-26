import { describe, expect, it } from 'vitest';
import { summariseInput } from '../../src/server/services/ai/ai-gateway.js';

describe('the AI audit log keeps no secret values', () => {
  it('hides the value of a password, key or token field at any depth, and keeps the rest', () => {
    const text = summariseInput({ title: 'Hello', password: 'hunter2', nested: { apiKey: 'sk-live-123', list: [{ token: 'abc', ok: 1 }] }, Authorization: 'Bearer xyz' });
    expect(text).not.toMatch(/hunter2|sk-live-123|"abc"|Bearer xyz/);
    expect(text).toContain('"title":"Hello"');
    expect(text).toContain('"ok":1');
    expect(text).toContain('[hidden]');
  });

  it('cuts the summary at 500 characters', () => {
    expect(summariseInput({ body: 'x'.repeat(2000) })).toHaveLength(500);
  });
});
