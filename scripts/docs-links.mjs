// Checks relative links in the repository Markdown docs (task 188).
// External URLs, site-absolute paths (/docs/...) and pure anchors are skipped:
// the built docs site has its own checker (scripts/site-links.mjs). A link
// target may be a file or a folder; a #anchor must match a heading in the
// target Markdown file (GitHub slug rules, simplified).
// Usage: node scripts/docs-links.mjs   Exit 1 when a link is broken.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const roots = [repo, join(repo, 'docs')];
const skipDirs = new Set(['node_modules', 'dist', '.git', 'site', 'planning']);

function markdownFiles(dir, depth = 0) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // docs/site is the Starlight site (checked after its build);
      // docs/planning is the historical record and links to moved files.
      if (depth === 0 && dir === repo && entry.name !== 'docs') continue;
      if (skipDirs.has(entry.name)) continue;
      out.push(...markdownFiles(join(dir, entry.name), depth + 1));
    } else if (entry.name.endsWith('.md')) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-');

function anchorsOf(file) {
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  return new Set([...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => slug(m[1])));
}

const files = [...new Set(roots.flatMap((r) => markdownFiles(r)))].sort();
const problems = [];
let checked = 0;
for (const file of files) {
  // Links inside code samples are examples, not links.
  const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const [, raw] of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = raw.replace(/^<|>$/g, '');
    if (/^(https?:|mailto:|tel:|\/)/.test(target)) continue;
    const [pathPart, anchor] = target.split('#');
    checked++;
    const dest = pathPart ? resolve(dirname(file), decodeURIComponent(pathPart)) : file;
    const shown = relative(repo, file).split(sep).join('/');
    if (!existsSync(dest)) {
      problems.push(`${shown} -> ${target} (missing)`);
    } else if (anchor && dest.endsWith('.md') && statSync(dest).isFile() && !anchorsOf(dest).has(decodeURIComponent(anchor).toLowerCase())) {
      problems.push(`${shown} -> ${target} (no such heading)`);
    }
  }
}
console.log(`${checked} relative doc links checked in ${files.length} files, ${problems.length} broken`);
for (const p of [...new Set(problems)].slice(0, 50)) console.log(' ', p);
process.exitCode = problems.length ? 1 : 0;
