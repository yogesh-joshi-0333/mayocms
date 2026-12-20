// Removes build output so the next `npm run build` starts from nothing (fixes odd SSR errors after a failed build).
// It never touches site data: the database, uploads, themes, plugins and .env stay where they are.
import { rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targets = [
  join('packages', 'core', 'dist'),
  join('packages', 'core', '.astro'),
  join('packages', 'core', 'test-results'),
];

for (const target of targets) {
  rmSync(join(root, target), { recursive: true, force: true });
  console.log(`removed ${target}`);
}
