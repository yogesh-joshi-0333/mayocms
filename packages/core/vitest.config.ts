import { defineConfig } from 'vitest/config';

// Integration tests boot a real server, hash passwords with Argon2 and spawn plugin
// processes; vitest's 5s default is too tight on loaded machines and slow CI runners.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
