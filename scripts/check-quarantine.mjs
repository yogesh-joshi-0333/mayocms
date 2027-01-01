// Flaky-test quarantine check (task 196). Policy: docs/ci.md.
//
// A test may only be switched off unconditionally (it.skip / test.skip /
// describe.skip / it.todo / xit / xtest / xdescribe) with a marker on the
// same line or within the two lines above it:
//
//   // QUARANTINE(#123, expires 2027-01-31)
//   it.skip('flaky thing', ...)
//
// The marker names the tracking issue and an expiry date at most 30 days
// out. CI fails when a skip has no marker, the marker is malformed, or the
// expiry has passed, so a quarantined test cannot be forgotten. Conditional
// skips (describe.skipIf for a database dialect or platform) are not
// quarantine and are not checked.
//
// Usage: node scripts/check-quarantine.mjs [dir ...]
// Default dirs: packages/core/tests, packages/core/src.
// QUARANTINE_TODAY=YYYY-MM-DD overrides "today" (used by the unit test).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const roots = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [join(repo, 'packages/core/tests'), join(repo, 'packages/core/src')];
const today = process.env.QUARANTINE_TODAY || new Date().toISOString().slice(0, 10);
const MAX_DAYS = 30;

const skipPattern = /\b(?:it|test|describe)\.(?:skip|todo)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(/;
const markerPattern = /QUARANTINE\(#(\d+),\s*expires\s+(\d{4}-\d{2}-\d{2})\)/;
const skipDirs = new Set(['node_modules', 'dist', '.git']);
const extensions = /\.(?:ts|tsx|js|mjs|cjs)$/;

function filesIn(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) filesIn(join(dir, entry.name), out);
    } else if (extensions.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const dayMs = 86_400_000;
const todayMs = Date.parse(`${today}T00:00:00Z`);
const errors = [];
const quarantined = [];

for (const root of roots) {
  if (!statSync(root, { throwIfNoEntry: false })) {
    errors.push(`${root}: directory not found`);
    continue;
  }
  for (const file of filesIn(root)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      const where = `${relative(repo, file)}:${index + 1}`;
      if (line.includes('QUARANTINE(') && !markerPattern.test(line)) {
        errors.push(`${where}: malformed marker, want QUARANTINE(#<issue>, expires YYYY-MM-DD)`);
      }
      if (!skipPattern.test(line)) return;
      const marker = [line, lines[index - 1] ?? '', lines[index - 2] ?? '']
        .map((candidate) => candidate.match(markerPattern))
        .find(Boolean);
      if (!marker) {
        errors.push(
          `${where}: unconditional skip/todo without a QUARANTINE(#<issue>, expires YYYY-MM-DD) marker (see docs/ci.md)`,
        );
        return;
      }
      const [, issue, expires] = marker;
      const expiresMs = Date.parse(`${expires}T00:00:00Z`);
      if (Number.isNaN(expiresMs)) {
        errors.push(`${where}: QUARANTINE(#${issue}) has an invalid expiry date "${expires}"`);
      } else if (expiresMs < todayMs) {
        errors.push(
          `${where}: QUARANTINE(#${issue}) expired on ${expires}; fix the test, delete it, or renew with an update on the issue`,
        );
      } else if (expiresMs - todayMs > MAX_DAYS * dayMs) {
        errors.push(
          `${where}: QUARANTINE(#${issue}) expires ${expires}, more than ${MAX_DAYS} days out; quarantine is short-term only`,
        );
      } else {
        quarantined.push(`${where}: #${issue} until ${expires}`);
      }
    });
  }
}

for (const entry of quarantined) console.log(`quarantined: ${entry}`);
if (errors.length) {
  for (const error of errors) console.error(error);
  console.error(`check-quarantine: ${errors.length} problem(s)`);
  process.exit(1);
}
console.log(`check-quarantine: ok (${quarantined.length} quarantined test(s), today ${today})`);
