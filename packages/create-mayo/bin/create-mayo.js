#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { stdin as input, stdout as output } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

function readInstallerVersion() {
  const pkgPath = resolve(fileURLToPath(new URL('../package.json', import.meta.url)));
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '0.1.0');
}

function parseArgs(argv) {
  const opts = {
    dir: '',
    yes: false,
    port: undefined,
    url: undefined,
    install: true,
    git: true,
    force: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') opts.yes = true;
    else if (arg === '--no-install') opts.install = false;
    else if (arg === '--no-git') opts.git = false;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) opts.port = Number(arg.slice('--port='.length));
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg.startsWith('--url=')) opts.url = arg.slice('--url='.length);
    else if (!arg.startsWith('-') && !opts.dir) opts.dir = arg;
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let folderName = opts.dir;
  let port = opts.port ?? 4444;
  let siteUrl = opts.url;
  let runInstall = opts.install;
  let runGit = opts.git;

  if (!opts.yes) {
    const rl = createInterface({ input, output });
    try {
      if (!folderName) {
        const ans = (await rl.question('Folder name (my-site): ')).trim();
        folderName = ans || 'my-site';
      }
      if (opts.port === undefined) {
        const ans = (await rl.question(`Port (${port}): `)).trim();
        if (ans) {
          const parsed = Number(ans);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
            throw new Error(`Invalid port: ${ans}`);
          }
          port = parsed;
        }
      }
      if (!siteUrl) {
        const defaultUrl = `http://localhost:${port}`;
        const ans = (await rl.question(`Site URL (${defaultUrl}): `)).trim();
        siteUrl = ans || defaultUrl;
      }
      if (opts.install) {
        const ans = (await rl.question('Run npm install now? (Y/n): ')).trim().toLowerCase();
        if (ans === 'n' || ans === 'no') runInstall = false;
      }
      if (opts.git) {
        const ans = (await rl.question('Initialize git repository? (Y/n): ')).trim().toLowerCase();
        if (ans === 'n' || ans === 'no') runGit = false;
      }
    } finally {
      rl.close();
    }
  } else {
    folderName = folderName || 'my-site';
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port: ${port}`);
    }
    siteUrl = siteUrl || `http://localhost:${port}`;
  }

  // Only the last part is the project name: a path such as C:\sites\shop is fine, its drive letter holds a colon.
  const projectName = basename(resolve(folderName));
  if (/[\x00-\x1f<>:"|?*]/.test(projectName) || projectName.length > 214) {
    throw new Error(`Invalid project name: ${JSON.stringify(folderName)}`);
  }

  if (!/^https?:\/\/[^\s\x00-\x1f]+$/i.test(siteUrl)) {
    throw new Error(`Invalid site URL: ${JSON.stringify(siteUrl)} (it must start with http:// or https://)`);
  }

  const targetDir = resolve(process.cwd(), folderName);
  if (existsSync(targetDir)) {
    const entries = readdirSync(targetDir);
    if (entries.length > 0 && !opts.force) {
      throw new Error(
        `Target directory "${folderName}" is not empty. Use --force to overwrite.`
      );
    }
  } else {
    mkdirSync(targetDir, { recursive: true });
  }

  const version = readInstallerVersion();
  const secret = randomBytes(32).toString('hex');
  const sitePkgName = basename(targetDir).toLowerCase().replace(/[^a-z0-9-_]+/g, '-') || 'mayo-site';

  const sitePkg = {
    name: sitePkgName,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      start: 'mayo start',
      migrate: 'mayo migrate',
    },
    dependencies: {
      mayocms: `^${version}`,
    },
    // npm 12 and later run install scripts only for packages named here; without them the database cannot open.
    allowScripts: { 'better-sqlite3': true, argon2: true },
    // The same safe versions the Mayo repository uses; npm reads this only from the package file of the site itself.
    overrides: { domutils: '^4.1.2' },
    engines: { node: '^24.11.0 || ^26.13.0' },
  };

  // Never overwrite files that hold user state: a regenerated .env would lose MAYO_SECRET_KEY,
  // making stored encrypted secrets (2FA, AI keys) unreadable.
  const kept = [];
  const writeNew = (name, data, options) => {
    const file = join(targetDir, name);
    if (existsSync(file)) {
      kept.push(name);
      return;
    }
    writeFileSync(file, data, options);
  };

  writeNew('package.json', `${JSON.stringify(sitePkg, null, 2)}\n`, 'utf8');
  // Refuse installs on an unsupported Node.js, so native modules are never built for the wrong version.
  writeNew('.npmrc', 'engine-strict=true\n', 'utf8');
  writeNew(
    '.env',
    `MAYO_SITE_DIR=.\nPORT=${port}\nSITE_URL=${siteUrl}\nMAYO_SECRET_KEY=${secret}\n`,
    // Owner-only: the file holds the key that encrypts stored secrets.
    { encoding: 'utf8', mode: 0o600 }
  );
  writeNew(
    '.gitignore',
    'node_modules/\ndata/\nuploads/\n.env\n',
    'utf8'
  );

  writeNew(
    'mayo.config.ts',
    [
      "import { defineConfig } from 'mayocms';",
      '',
      '// Site settings. Values in .env or the environment win over this file.',
      '// Options: port, host, siteUrl, database { client, url, path }, uploadsDir, logLevel.',
      'export default defineConfig({',
      "  // database: { client: 'sqlite', path: './data/mayo.db' },",
      '});',
      '',
    ].join('\n'),
    'utf8'
  );

  for (const dir of ['data', 'uploads', 'themes', 'plugins']) {
    const full = join(targetDir, dir);
    mkdirSync(full, { recursive: true });
    writeFileSync(join(full, '.gitkeep'), '', 'utf8');
  }

  writeNew(
    'README.md',
    `# ${sitePkgName}\n\nPowered by [Mayo CMS](https://mayo.devyogesh.com).\n\n## Next Steps\n\n\`\`\`bash\nnpm start\n\`\`\`\n\nOpen ${siteUrl}/setup to complete the setup wizard. It asks for the setup code that \`npm start\` prints (also in \`data/setup-token\`).\n\nDocumentation: https://mayo.devyogesh.com/docs\n`,
    'utf8'
  );

  if (kept.length > 0) console.log(`Kept existing files (not overwritten): ${kept.join(', ')}`);

  if (runInstall) {
    const res = spawnSync('npm', ['install'], { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });
    if (res.status !== 0) {
      throw new Error('npm install failed.');
    }
  }

  if (runGit) {
    spawnSync('git', ['init'], { cwd: targetDir, stdio: 'inherit', shell: process.platform === 'win32' });
  }

  console.log(`\ncd ${folderName} && npm start  →  open http://localhost:${port}/setup (enter the setup code npm start prints)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
