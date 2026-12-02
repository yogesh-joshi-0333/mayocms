import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The admin UI has no component-test setup; this guards the one line that matters.
describe('admin passkey login', () => {
  it('asks the authenticator for the user verification level the server chose', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/admin/views/LoginView.tsx'), 'utf8');
    expect(src).not.toMatch(/userVerification:\s*'(preferred|discouraged|required)'/);
    expect(src).toMatch(/userVerification:\s*optJson\.data\.userVerification/);
  });
});
