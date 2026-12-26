import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { plainValidationMessage } from '../../src/server/http/validation-message.js';

const schema = z.object({ username: z.string().min(3), email: z.string().email(), password: z.string().min(8) });
const first = (input: unknown) => {
  const r = schema.safeParse(input);
  return r.success ? '' : plainValidationMessage(r.error.issues, 'fallback');
};

describe('plain validation messages (QA U18)', () => {
  it('names the field and the rule', () => {
    expect(first({ username: 'abc', email: 'a@b.co', password: 'short' })).toBe('Password must be at least 8 characters.');
    expect(first({ username: 'ab', email: 'a@b.co', password: 'longenough' })).toBe('Username must be at least 3 characters.');
    expect(first({ username: 'abc', email: 'nope', password: 'longenough' })).toContain('Email: enter a valid email');
    expect(first({ email: 'a@b.co', password: 'longenough' })).toBe('Username is required.');
  });
});
