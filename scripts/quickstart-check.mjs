// Checks that the quickstart and tutorial pages still match the code
// (task 187): every `npm run <script>` they name exists in the root
// package.json, every `npm run cli -- <command>` / `npx mayo <command>`
// exists in CLI_COMMANDS, the Node engines range and the default port they
// quote match the code, the one-line installers they link to exist, and the
// JavaScript/JSON samples in the five tutorials still parse (compiled, not
// run). Dependency-free so CI can run it anywhere; the unit test
// tests/unit/quickstart-docs.test.ts runs it in the normal suite, which is
// how it is executed in CI.
// Usage: node scripts/quickstart-check.mjs [repo-root]
// Exit 1 when a page has drifted from the code.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const repo = process.argv[2] ?? join(fileURLToPath(import.meta.url), '..', '..');

// The pages a new user follows first, plus the five tutorials whose code
// samples must compile.
const QUICKSTART_PAGES = [
  'README.md',
  'docs/site/src/content/docs/getting-started.mdx',
  'docs/site/src/content/docs/install/index.mdx',
  'docs/site/src/content/docs/guides/cookbook.mdx',
];
const TUTORIALS = [
  'docs/site/src/content/docs/plugins/first-plugin.mdx',
  'docs/site/src/content/docs/themes/build-a-theme.mdx',
  'docs/site/src/content/docs/guides/edit-your-site.mdx',
  'docs/site/src/content/docs/guides/wordpress-import.mdx',
  'docs/site/src/content/docs/guides/backups.mdx',
];

const problems = [];
let commands = 0;
let samples = 0;

const read = (rel) => {
  const path = join(repo, rel);
  if (!existsSync(path)) {
    problems.push(`${rel} (missing)`);
    return '';
  }
  return readFileSync(path, 'utf8');
};

const rootPkg = JSON.parse(read('package.json') || '{}');
const rootScripts = new Set(Object.keys(rootPkg.scripts ?? {}));

// CLI command names, read from the CLI_COMMANDS table in cli.ts.
const cliSource = read('packages/core/src/server/cli.ts');
const cliTable = /export const CLI_COMMANDS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(cliSource)?.[1] ?? '';
const cliCommands = new Set(
  [...cliTable.matchAll(/^\s{2}'?([a-z][a-z0-9:_-]*)'?:/gm)].map((m) => m[1]),
);
if (cliCommands.size === 0) problems.push('packages/core/src/server/cli.ts (no CLI_COMMANDS parsed)');

// Fenced blocks, including the indented ones inside <Steps> lists.
function blocks(text) {
  const out = [];
  const lines = text.split('\n');
  let open = null;
  for (const line of lines) {
    const fence = /^(\s*)```(\S+)?/.exec(line);
    if (fence && !open) {
      open = { indent: fence[1].length, lang: (fence[2] ?? '').toLowerCase(), body: [] };
    } else if (fence && open) {
      out.push(open);
      open = null;
    } else if (open) {
      open.body.push(line.slice(Math.min(open.indent, line.length - line.trimStart().length)));
    }
  }
  return out.map((b) => ({ lang: b.lang, code: b.body.join('\n') }));
}

function checkCommand(page, line) {
  const cli = /(?:npm run cli --|npx mayo)\s+([a-z][a-z0-9:_-]*|--help|--version)/.exec(line);
  if (cli) {
    commands++;
    if (!cli[1].startsWith('--') && !cliCommands.has(cli[1])) {
      problems.push(`${page}: CLI command '${cli[1]}' is not in CLI_COMMANDS`);
    }
    return;
  }
  const run = /npm run\s+([a-z][a-z0-9:_-]*)/.exec(line);
  if (run) {
    commands++;
    if (!rootScripts.has(run[1])) {
      problems.push(`${page}: 'npm run ${run[1]}' is not a root package.json script`);
    }
  }
}

for (const page of [...QUICKSTART_PAGES, ...TUTORIALS]) {
  const text = read(page);
  if (!text) continue;
  for (const block of blocks(text)) {
    if (['sh', 'bash', 'shell', 'powershell'].includes(block.lang)) {
      for (const line of block.code.split('\n')) checkCommand(page, line);
    }
  }
  // Inline mentions such as `npm run cli -- doctor` in prose.
  for (const [, span] of text.matchAll(/`([^`\n]+)`/g)) checkCommand(page, span);
}

// The Node range and default port the quickstart quotes must match the code.
const engines = rootPkg.engines?.node ?? '';
const envSource = read('packages/core/src/server/config/env.ts');
const defaultPort = /PORT:[^=]*\.default\((\d+)\)/.exec(envSource)?.[1];
for (const page of QUICKSTART_PAGES) {
  const text = read(page);
  for (const [, quoted] of text.matchAll(/`(\^[\d.]+ \|\| \^[\d.]+)`/g)) {
    if (quoted !== engines) problems.push(`${page}: quotes Node '${quoted}', package.json engines is '${engines}'`);
  }
  for (const [, port] of text.matchAll(/localhost:(\d+)/g)) {
    if (defaultPort && port !== defaultPort) {
      problems.push(`${page}: quotes localhost:${port}, default PORT is ${defaultPort}`);
    }
  }
}

// The one-line installers the quickstart links to must exist in the repo.
for (const installer of ['docs/site/homepage/install.sh', 'docs/site/homepage/install.ps1']) {
  if (!existsSync(join(repo, installer))) problems.push(`${installer} (missing)`);
}

// Tutorial samples must at least compile/parse as written.
for (const page of TUTORIALS) {
  const text = read(page);
  for (const block of blocks(text)) {
    if (['js', 'cjs', 'mjs', 'javascript'].includes(block.lang)) {
      samples++;
      // Samples may use ESM syntax; compile the body without module lines.
      const body = block.code
        .replace(/^import[\s\S]*?;$/gm, '')
        .replace(/^export default /gm, 'void ')
        .replace(/^export /gm, '');
      try {
        new Script(body, { filename: page });
      } catch (err) {
        problems.push(`${page}: JavaScript sample does not parse: ${err.message.split('\n')[0]}`);
      }
    } else if (block.lang === 'html') {
      samples++;
      const opens = (block.code.match(/\{\{/g) ?? []).length;
      const closes = (block.code.match(/\}\}/g) ?? []).length;
      if (opens !== closes) {
        problems.push(`${page}: HTML sample has ${opens} '{{' placeholders but ${closes} '}}'`);
      }
    } else if (block.lang === 'json') {
      samples++;
      try {
        JSON.parse(block.code);
      } catch (err) {
        problems.push(`${page}: JSON sample does not parse: ${err.message}`);
      }
    }
  }
}

console.log(
  `quickstart check: ${commands} documented commands, ${samples} tutorial samples, ` +
    `${QUICKSTART_PAGES.length + TUTORIALS.length} pages, ${problems.length} problems`,
);
for (const p of [...new Set(problems)]) console.log(' ', p);
process.exitCode = problems.length ? 1 : 0;
