import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Sign-up answers the same for a new, taken and reserved name. That only hides
// which names exist if it also takes the same time: the taken branch used to
// answer straight after hashing, while a new account first inserted the user,
// wrote the audit row and stored the verification token, so response time
// alone showed which addresses were new. The answer now goes out before those
// writes (the mail already did); they run in the background, in order, so the
// mailed link still only exists after its token row is stored.
describe('registration answer timing', () => {
  it('answers before the account writes, like the taken-name branch', () => {
    const auth = readFileSync(join(import.meta.dirname, '../../src/server/routes/auth.ts'), 'utf8');
    const handler = auth.slice(auth.indexOf("'/register'"), auth.indexOf("'/verify-email'"));
    const answer = handler.lastIndexOf('accepted();');
    expect(answer).toBeGreaterThan(-1);
    expect(answer).toBeLessThan(handler.indexOf('db.insert(users)'));
    expect(answer).toBeLessThan(handler.indexOf('recordAudit'));
    expect(answer).toBeLessThan(handler.indexOf('sendEmailVerification'));
  });
});
