import { defineConfig } from 'vitest/config';

// Integration tests boot a real server, hash passwords with Argon2 and spawn plugin
// processes; vitest's 5s default is too tight on loaded machines and slow CI runners.
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Gives each test file / app its own PostgreSQL or MySQL database under test:postgres / test:mysql.
    setupFiles: ['tests/setup/server-database.ts'],
    coverage: {
      include: ['src/server/**/*.ts'],
      reporter: ['text-summary', 'text'],
      // Ratchet: a few points below the 2026-11-30 baseline (73/60/73/74). Raise these as
      // coverage grows; never lower them to make a PR pass.
      thresholds: { statements: 70, branches: 57, functions: 70, lines: 72 },
    },
  },
});
