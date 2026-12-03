import tseslint from 'typescript-eslint';
import eslintPluginAstro from 'eslint-plugin-astro';

export default tseslint.config(
  {
    ignores: ['dist/**', '.astro/**', 'node_modules/**', 'data/**', 'uploads/**', 'coverage/**', '**/*.cjs'],
  },
  ...tseslint.configs.recommended,
  ...eslintPluginAstro.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-namespace': 'off',
      '@typescript-eslint/triple-slash-reference': 'off',
    },
  },
  {
    // The admin uses Mayo's own dialogs (src/admin/components/Dialog.tsx), never the browser's popups.
    files: ['src/admin/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...['confirm', 'prompt', 'alert'].map((property) => ({
          object: 'window',
          property,
          message: 'Use confirmDialog / promptDialog / formDialog / alertDialog from src/admin/components/Dialog.tsx.',
        })),
      ],
      'no-restricted-globals': [
        'error',
        ...['confirm', 'prompt', 'alert'].map((name) => ({
          name,
          message: 'Use confirmDialog / promptDialog / formDialog / alertDialog from src/admin/components/Dialog.tsx.',
        })),
      ],
    },
  },
  {
    // Type-aware promise checks for server code: a missing `await` (e.g. `if (getUser())`
    // on an async function) compiles fine but is always truthy at runtime.
    files: ['src/server/**/*.ts', 'src/plugins/**/*.ts'],
    ignores: ['**/.gitkeep.ts'],
    languageOptions: {
      parserOptions: { project: ['./tsconfig.server.json'], tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  }
);
