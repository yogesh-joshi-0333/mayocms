#!/usr/bin/env node
/**
 * @module cli.ts
 * @description Mayo Developer & Admin CLI.
 * Commands:
 *   - migrate
 *   - user:reset-password <username> [newPassword | --stdin]
 *   - user:reset-2fa <username>
 *   - user:unlock <username>
 *   - scaffold:theme <slug>
 *   - scaffold:plugin <slug>
 *   - plugin:pack <dir> | theme:pack <dir> (themes:pack)
 *   - themes:validate <dir> | themes:new <slug>
 */

// Only light modules are imported here. Each command loads what it needs, so --help, make:* and
// the other file commands do not wait for the server, Astro and the database drivers.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants, existsSync, mkdirSync, statfsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isSupportedNode } from './services/shared/node-version.js';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parsePort } from './listen.js';
import {
  starterAstroThemeFiles,
  starterControllerFile,
  starterMiddlewareFile,
  starterPluginFiles,
  starterThemeFiles,
  starterViewFile,
} from './services/starters/starter-files.js';
import { updateEnvFile } from './config/env-file.js';
import { loadSiteConfig } from './config/site-config.js';
import { getSiteDir, PACKAGE_DIR } from './config/paths.js';
import type { DatabaseConnection } from './db/client.js';
import type { SwitchTarget } from './services/db/db-switch.js';

/** Database helpers, for the commands that read or write it. */
async function database() {
  const [client, queries, schema, { eq }] = await Promise.all([
    import('./db/client.js'),
    import('./db/async-adapter.js'),
    import('./db/schema.js'),
    import('drizzle-orm'),
  ]);
  return { ...client, ...queries, ...schema, eq };
}

function validateSlug(slug: string): string {
  const clean = slug.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(clean)) {
    throw new Error(`Invalid slug '${slug}'. Use lowercase letters, numbers, and hyphens only.`);
  }
  return clean;
}

const FIELD_TYPES = ['text', 'textarea', 'number', 'boolean', 'date', 'image', 'select', 'multiselect', 'relation', 'media', 'repeater', 'json'] as const;

export interface FieldSpec {
  fieldKey: string;
  fieldType: (typeof FIELD_TYPES)[number];
  isRequired: boolean;
  options?: string[];
}

/** Parses "price:number!,size:select(s|m|l)" → field specs. Throws a readable error on mistakes. */
export function parseFieldSpecs(spec: string): FieldSpec[];
export function parseFieldSpecs<T extends string>(spec: string, types: readonly T[]): Array<Omit<FieldSpec, 'fieldType'> & { fieldType: T }>;
export function parseFieldSpecs(spec: string, types: readonly string[] = FIELD_TYPES): FieldSpec[] {
  if (!spec.trim()) return [];
  return spec.split(',').map((raw) => {
    const m = /^\s*([a-z][a-z0-9_]*)\s*:\s*([a-zA-Z]+)\s*(?:\(([^)]*)\))?\s*(!)?\s*$/.exec(raw);
    if (!m) throw new Error(`Invalid field "${raw.trim()}". Use name:type, e.g. price:number or size:select(s|m|l).`);
    const [, fieldKey, type, opts, required] = m;
    if (!types.includes(type!)) {
      throw new Error(`Unknown field type "${type}" in "${raw.trim()}". Types: ${types.join(', ')}.`);
    }
    const options = opts?.split('|').map((o) => o.trim()).filter(Boolean);
    if ((type === 'belongsTo' || type === 'manyToMany') && options?.length !== 1) {
      throw new Error(`Relation "${fieldKey}" needs one target model, e.g. ${fieldKey}:${type}(category).`);
    }
    if ((type === 'select' || type === 'multiselect') && !options?.length) {
      throw new Error(`Field "${fieldKey}" needs options, e.g. ${fieldKey}:${type}(a|b|c).`);
    }
    return { fieldKey: fieldKey!, fieldType: type as FieldSpec['fieldType'], isRequired: Boolean(required), ...(options?.length ? { options } : {}) };
  });
}

/** A CLI failure with its own exit code: 2 usage, 3 doctor failure, 4 confirmation needed. */
export class CliError extends Error {
  constructor(
    public exitCode: number,
    message: string
  ) {
    super(message);
    this.name = 'CliError';
  }
}

type FlagKind = 'boolean' | 'string';
/**
 * Every command and the flags it accepts (#37). Validation runs through node:util parseArgs
 * before dispatch, so an unknown flag, a missing value or a value on a boolean flag is a
 * usage error (exit 2) instead of being silently ignored. `destructive` commands replace
 * data and need `--yes` (or a yes at the prompt in a terminal). `passthrough` commands
 * hand their arguments to someone else (a plugin), so their flags are not Mayo's to check.
 */
export const CLI_COMMANDS: Record<string, { flags?: Record<string, FlagKind>; destructive?: boolean; passthrough?: boolean }> = {
  start: { flags: { port: 'string' } },
  dev: { flags: { port: 'string' } },
  doctor: { flags: { json: 'boolean' } },
  diagnostics: { flags: { json: 'boolean' } },
  help: {},
  migrate: {},
  'db:migrate': {},
  'db:status': { flags: { json: 'boolean' } },
  'db:switch': { flags: { to: 'string', url: 'string', path: 'string', force: 'boolean', 'dry-run': 'boolean', yes: 'boolean' }, destructive: true },
  'db:seed': { flags: { force: 'boolean' } },
  'db:rollback': { flags: { yes: 'boolean' }, destructive: true },
  'secrets:rotate': {},
  'models:sync': { flags: { confirm: 'boolean' } },
  'routes:list': { flags: { json: 'boolean' } },
  'make:model': { flags: { fields: 'string', plural: 'string', label: 'string', table: 'boolean', file: 'boolean', public: 'boolean', force: 'boolean' } },
  'make:controller': { flags: { force: 'boolean' } },
  'make:middleware': { flags: { force: 'boolean' } },
  'make:view': { flags: { force: 'boolean' } },
  'make:migration': { flags: { force: 'boolean' } },
  'make:seed': { flags: { force: 'boolean' } },
  'make:theme': { flags: { astro: 'boolean' } },
  'make:plugin': {},
  'scaffold:theme': { flags: { astro: 'boolean' } },
  'scaffold:plugin': {},
  'theme:build': { flags: { out: 'string' } },
  'plugin:check': { flags: { json: 'boolean' } },
  'theme:check': { flags: { json: 'boolean' } },
  'plugin:pack': { flags: { out: 'string' } },
  'theme:pack': { flags: { out: 'string' } },
  'themes:validate': {},
  'theme:validate': {},
  'themes:new': { flags: { astro: 'boolean' } },
  'themes:pack': { flags: { out: 'string' } },
  'config:export': {},
  'config:import': { flags: { 'dry-run': 'boolean' } },
  // config:reset and privacy:erase keep their own always-required --force / --yes
  // gates in their handlers; they are not prompt-or---yes destructive commands.
  'config:reset': { flags: { force: 'boolean' } },
  'user:create': { flags: { role: 'string' } },
  'user:reset-password': { flags: { stdin: 'boolean' } },
  'user:reset-2fa': {},
  'user:unlock': {},
  'privacy:export': {},
  'privacy:erase': { flags: { yes: 'boolean' } },
  'generate:types': {},
  'ai:context': {},
  ai: { flags: { user: 'string', json: 'boolean' } },
  'ai:tool': { flags: { json: 'string', user: 'string', ai: 'boolean' } },
  'ai:tools': {},
  'ai:call': { flags: { json: 'string', user: 'string', ai: 'boolean' } },
  'ai:proposals': { flags: { status: 'string', limit: 'string', json: 'boolean' } },
  'ai:policy': { flags: { json: 'boolean' } },
  'ai:audit': { flags: { limit: 'string', json: 'boolean' } },
  'plugin:run': { passthrough: true },
  'marketplace:keygen': {},
  'marketplace:sign': { flags: { key: 'string' } },
  'marketplace:sign-entry': { flags: { key: 'string' } },
  backup: {},
  'backup:create': {},
  'backup:list': { flags: { json: 'boolean' } },
  'backup:restore': { flags: { yes: 'boolean' }, destructive: true },
  'backup:bundle': {},
  'backup:bundle-check': {},
  'backup:bundle-restore': { flags: { yes: 'boolean' }, destructive: true },
  'update:check': {},
  update: { flags: { yes: 'boolean' }, destructive: true },
  'update:status': { flags: { json: 'boolean' } },
  'update:rollback': { flags: { 'files-only': 'boolean', yes: 'boolean' }, destructive: true },
};

/** Closest command name, for "did you mean" on a typo. */
function closestCommand(command: string): string | null {
  let best: string | null = null;
  let bestScore = Infinity;
  for (const name of Object.keys(CLI_COMMANDS)) {
    const dp = Array.from({ length: name.length + 1 }, (_, i) => i);
    for (let i = 1; i <= command.length; i++) {
      let prev = dp[0]!;
      dp[0] = i;
      for (let j = 1; j <= name.length; j++) {
        const cur = dp[j]!;
        dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (command[i - 1] === name[j - 1] ? 0 : 1));
        prev = cur;
      }
    }
    if (dp[name.length]! < bestScore) {
      bestScore = dp[name.length]!;
      best = name;
    }
  }
  return bestScore <= 3 ? best : null;
}

/** Checks a command's flags with parseArgs; a mistake is a usage error (exit 2) naming the flag. */
function validateFlags(command: string, args: string[]): void {
  const spec = CLI_COMMANDS[command]!;
  if (spec.passthrough) return;
  const options: Record<string, { type: FlagKind }> = {};
  for (const [name, kind] of Object.entries(spec.flags ?? {})) options[name] = { type: kind };
  try {
    parseArgs({ args, options, strict: true, allowPositionals: true });
  } catch (err) {
    const detail = err instanceof Error ? err.message.split('\n')[0]! : String(err);
    throw new CliError(2, `${detail} (command '${command}'; run "mayo ${command} --help" for its flags)`);
  }
}

export interface CliOptions {
  baseDir?: string;
  dbPath?: string;
  readStdin?: () => Promise<string>;
  /** Overrides terminal detection (tests, wrappers). Default: stdin and stdout are terminals. */
  isTTY?: boolean;
  /** Asks the destructive-command question in a terminal. Default: a [y/N] prompt. */
  confirm?: (question: string) => Promise<boolean>;
}

/**
 * Destructive commands need `--yes` when there is no terminal to ask in (exit 4, nothing
 * changed), and a yes at the prompt when there is one. Called after the command's own
 * usage checks, before anything is replaced.
 */
async function confirmDestructive(command: string, args: string[], options: CliOptions): Promise<void> {
  if (args.includes('--yes')) return;
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!isTTY) {
    throw new CliError(4, `'${command}' replaces data and needs confirmation, but there is no terminal to ask in. Add --yes if you mean it. Nothing was changed.`);
  }
  const ask =
    options.confirm ??
    (async (question: string) => {
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return /^y(es)?$/i.test((await rl.question(question)).trim());
      } finally {
        rl.close();
      }
    });
  if (!(await ask(`'${command}' replaces data. Continue? [y/N] `))) {
    throw new CliError(4, `Stopped: '${command}' was not confirmed. Nothing was changed. Add --yes to skip the question.`);
  }
}

/** Value of `--name value` or `--name=value`. */
function flagValue(args: string[], name: string): string | undefined {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return args[i]!.includes('=') ? args[i]!.slice(args[i]!.indexOf('=') + 1) : args[i + 1];
}

/** make:controller / make:middleware / make:view / make:migration. Names are checked so nothing lands outside the site folder. */
/**
 * `mayo start` runs in production unless the shell or the site's .env says otherwise (`mayo dev` sets development).
 * Returns true when it set the default.
 */
export function applyProductionDefault(baseDir: string): boolean {
  if (process.env.NODE_ENV) return false;
  try {
    if (/^\s*NODE_ENV\s*=/m.test(readFileSync(join(baseDir, '.env'), 'utf8'))) return false;
  } catch {
    /* no .env file */
  }
  process.env.NODE_ENV = 'production';
  return true;
}

export function makeSiteFile(baseDir: string, command: string, name: string, force: boolean): string {
  const rules: Record<string, { re: RegExp; hint: string }> = {
    'make:controller': { re: /^[A-Z][A-Za-z0-9]*$/, hint: 'PascalCase, e.g. ProductController' },
    'make:middleware': { re: /^[A-Za-z][A-Za-z0-9]*$/, hint: 'letters and numbers, e.g. requireMember' },
    'make:view': { re: /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/, hint: 'lowercase path, e.g. product/show' },
    'make:migration': { re: /^[a-z][a-z0-9_]*$/, hint: 'snake_case, e.g. create_orders' },
    'make:seed': { re: /^[a-z][a-z0-9_]*$/, hint: 'snake_case, e.g. sample_products' },
  };
  const rule = rules[command]!;
  if (!rule.re.test(name)) throw new Error(`Invalid name '${name}'. Use ${rule.hint}.`);

  let file: string;
  let body: string;
  if (command === 'make:controller') {
    file = join(baseDir, 'controllers', `${name}.ts`);
    body = starterControllerFile(name);
  } else if (command === 'make:middleware') {
    file = join(baseDir, 'middleware', `${name}.ts`);
    body = starterMiddlewareFile(name);
  } else if (command === 'make:view') {
    file = join(baseDir, 'views', ...name.split('/')) + '.html';
    body = starterViewFile(name);
  } else if (command === 'make:seed') {
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    file = join(baseDir, 'seeders', `${stamp}_${name}.sql`);
    body = `-- ${name}\n-- Sample data. Runs with "mayo db:seed" (all files, in order) or "mayo db:seed ${name}".\n-- It can run more than once: start by deleting the rows it adds.\n`;
  } else {
    const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    file = join(baseDir, 'migrations', `${stamp}_${name}.sql`);
    body = `-- ${name}\n-- Runs once with "mayo db:migrate". Write SQL for your database engine (SQLite, PostgreSQL or MySQL).\n`;
  }
  if (existsSync(file) && !force) throw new Error(`${file} already exists. Use --force to overwrite it.`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, 'utf8');
  return `Created ${file}`;
}

const titleCase = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Model Builder fields from `--fields "name:text!,category:belongsTo(category)"`. */
function modelFieldsFromFlag<T extends string>(args: string[], types: readonly T[]) {
  return parseFieldSpecs(flagValue(args, 'fields') ?? '', types).map((f) => ({
    name: f.fieldKey,
    label: titleCase(f.fieldKey),
    type: f.fieldType,
    ...(f.isRequired ? { required: true } : {}),
    ...(f.fieldType === 'select' ? { options: f.options } : {}),
    ...(f.fieldType === 'belongsTo' || f.fieldType === 'manyToMany' ? { target: f.options![0]!.toLowerCase() } : {}),
  }));
}

/** The whole of standard input as text (for `--stdin`). */
async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

/** First line without its line ending (`\n` or `\r\n`, so piping works the same on Windows). */
function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0] ?? '';
}

/** Help text: one entry per command (an entry may span lines). */
const HELP_LINES: string[] = [
      '  start                                         Run pending migrations and start server',
      '  start [--port <n>]                            Start the server (asks for another port if it is busy)',
      '  db:migrate (or migrate)                       Run pending Mayo migrations, then the site\'s migrations/*.sql',
      '  db:status [--json]                            Exit 1 and list migrations when any are pending',
      '  db:switch --to postgres|mysql --url <url> [--force] [--dry-run] [--yes]  Copy all data to PostgreSQL or MySQL and switch the site to it',
      '  db:switch --to sqlite [--path <file>] [--force] [--dry-run] [--yes]  Copy all data to SQLite and switch the site to it',
      '  user:create <login> <email> [--role=<role>]   Create user with generated password',
      '  user:reset-password <username> [newPassword | --stdin]\n                                                Reset a user password (--stdin reads it from standard input; generated and printed when left out)',
      '  user:reset-2fa <username>                     Turn off two-factor login (lost phone)',
      '  user:unlock <username>                        Clear sign-in throttling and two-factor pause for an account',
  '  privacy:export <email>                        Print everything the site holds about a person, as JSON',
  '  privacy:erase <email> --yes                   Anonymise a person (account, comments, form entries); cannot be undone',
      '  make:model <slug> [--fields "price:number!,size:select(s|m|l)"] [--plural Products]\n                                                Create a content type (model) with fields',
      '  make:model <slug> --table [--fields "name:text!,price:decimal,category:belongsTo(category)"] [--public]\n                                                Create a Model Builder model with its own table',
      '  make:model <Name> --file [--fields "..."] [--public] [--force]\n                                                Write models/<name>.ts (a code-owned model, synced at startup)',
      '  models:sync [--confirm]                       Apply models/*.ts; --confirm also applies field removals/renames (backup first)',
      '  backup (or backup:create)                     Back up the whole database (SQLite: file copy; PostgreSQL/MySQL: .json.gz)',
      '  backup:bundle <folder>                        Whole-site bundle: database + media, themes, plugins, config (passphrase: MAYO_BACKUP_PASSPHRASE)',
      '  backup:bundle-check <folder> | backup:bundle-restore <folder> [--yes]   Check a bundle / put its files back',
      '  backup:list [--json] | backup:restore <fileName> [--yes]   List backups / restore one (a safety backup is taken first)',
      '  db:rollback [--yes]                           Undo the newest database update, only if it ships a down file (a backup is taken first)',
      '  update:check | update [--yes] | update:status [--json]   Look for a newer signed release / install it (backup first) / show state',
      '  update:rollback <snapshot> [--files-only] [--yes]   Go back to an earlier version (and its database backup)',
      '  dev [--port <n>]                              Start in development mode (hot reload of routes, controllers, views, models)',
      '  make:theme <slug> | make:plugin <slug>        Same as scaffold:theme / scaffold:plugin',
      '  make:controller <Name> [--force]              Create controllers/<Name>.ts',
      '  make:middleware <name> [--force]              Create middleware/<name>.ts',
      '  make:view <path> [--force]                    Create views/<path>.html (e.g. product/show)',
      '  make:migration <name>                         Create migrations/<timestamp>_<name>.sql (run with db:migrate)',
      '  make:seed <name>                              Create seeders/<timestamp>_<name>.sql (run with db:seed)',
      '  db:seed [name] [--force]                      Run the site\'s seeders/*.sql (sample data; refused in production without --force)',
      '  scaffold:theme <slug> [--astro]               Create a new theme starter',
      '  theme:build <dir> [--out <file.zip>]          Build an Astro theme into an astro-ssr ZIP',
      '  scaffold:plugin <slug>                        Create a new plugin starter',
      '  plugin:check <dir> [--json]                   Check a plugin folder (manifest, permissions, entry, security scan); exit 1 on errors',
      '  theme:check <dir> [--json]                    Check a theme folder (manifest, entry, security scan); exit 1 on errors',
      '  plugin:pack <dir> [--out <file.zip>]          Pack a plugin folder into an uploadable ZIP (runs plugin:check first)',
      '  theme:pack <dir> [--out <file.zip>]           Pack an HTML theme folder into an uploadable ZIP (runs theme:check first)',
      '  themes:validate <dir> | theme:validate <dir>  Check theme.json and warn about a missing 404 or external resources',
      '  themes:new <slug> [--astro]                   Same as scaffold:theme',
      '  themes:pack <dir> [--out <file.zip>]          Same as theme:pack',
      '  secrets:rotate                                Re-encrypt stored secrets under a new MAYO_SECRET_KEY (old key in MAYO_SECRET_KEY_PREVIOUS)',
      '  config:export [file]                          Write site + saved server settings as JSON (secrets never included); no file prints it',
      '  config:import <file> [--dry-run]              Import a settings file from config:export; --dry-run only shows what would change',
      '  config:reset --force                          Settings back to defaults (account passwords are forgotten; history keeps a way back)',
      '  generate:types                                Generate TS types for post types and models',
  '  routes:list [--json]                          List every route in serving order (core, developer, no-code) and flag shadowed ones',
      '  ai:context                                    Write AGENTS.md (site context for AI tools) into the site folder',
      '  ai "<prompt>" [--user <login>] [--json]       Ask the AI assistant (provider set in Admin → AI Policy & Log); writes become proposals per the AI policy',
      '  ai:tool [<name> --json \'{...}\'] [--user <login>] [--ai]\n                                                List AI tools, or run one as a user (default: first super admin); --ai = as an AI client',
      '  ai:tools                                      List AI tools (same as ai:tool with no name)',
      '  ai:call <name> [--json \'{...}\'] [--user <login>] [--ai]\n                                                Run one AI tool (same as ai:tool <name>)',
      '  ai:proposals [--status <status>] [--limit <n>]  List AI proposals waiting for review (default: pending)',
      '  ai:policy [<off|read|proposals|direct>]       Show the AI policy, or set the site mode',
      '  ai:audit [--limit <n>]                        Show the newest AI audit log entries',
      '  plugin:run <slug> <command> [args...]         Run a command an active plugin provides (permission cli:commands)',
      '  marketplace:keygen [keyId]                    Create an Ed25519 publisher keypair',
      '  marketplace:sign <zip> --key <private-key-file> Print the SHA-256 and signature for a package',
      '  marketplace:sign-entry <entry.json> --key <private-key-file> Print the metaSignature for a catalogue entry',
  '  doctor [--json]                               Check Node, writable folders, disk space, database and migrations (exit 3 on a failure)',
  '  diagnostics [--json]                          Print a support bundle (versions, setting names, doctor results) with secrets scrubbed',
  '  help [<command>]                              This list, or the usage for one command',
  '  --version                                     Print the installed Mayo version',
];

/** Usage lines for one command (`mayo <command> --help`), or null when no help entry names it. */
function helpFor(command: string): string | null {
  const hits = HELP_LINES.filter((l) => l.trim().split(/\s+/).some((t) => t === command || t === `(or`) && l.trim().split(/\s{2,}/)[0]!.split(/[\s|()]+/).includes(command));
  return hits.length ? hits.join('\n') : null;
}

/** Environment checks for `mayo doctor`. */
async function runDoctor(baseDir: string, dbPath: string): Promise<{ ok: boolean; checks: Array<{ name: string; status: 'ok' | 'warn' | 'fail'; detail: string }> }> {
  const checks: Array<{ name: string; status: 'ok' | 'warn' | 'fail'; detail: string }> = [];
  const add = (name: string, status: 'ok' | 'warn' | 'fail', detail: string) => checks.push({ name, status, detail });
  add('node', isSupportedNode(process.versions.node) ? 'ok' : 'fail', `Node ${process.versions.node} (needs 24.11+ or 26.13+)`);
  for (const dir of [baseDir, join(baseDir, 'data')]) {
    try {
      accessSync(dir, fsConstants.W_OK);
      add(`writable ${dir}`, 'ok', 'writable');
    } catch {
      add(`writable ${dir}`, existsSync(dir) ? 'fail' : 'warn', existsSync(dir) ? 'not writable' : 'does not exist yet');
    }
  }
  try {
    const st = statfsSync(baseDir);
    const freeMb = Math.floor((st.bavail * st.bsize) / 1048576);
    add('disk', freeMb < 100 ? 'fail' : freeMb < 500 ? 'warn' : 'ok', `${freeMb} MB free`);
  } catch {
    add('disk', 'warn', 'could not read free space');
  }
  try {
    await import('better-sqlite3');
    add('native modules', 'ok', 'better-sqlite3 loads');
  } catch (err) {
    add('native modules', 'fail', `better-sqlite3 does not load: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
  }
  if (!process.env.DATABASE_URL && !existsSync(dbPath)) {
    add('database', 'warn', `no database at ${dbPath} (run mayo db:migrate or the installer)`);
  } else {
    try {
      const { getDatabase } = await database();
      const { pendingMigrations } = await import('./db/migrate.js');
      const pending = await pendingMigrations(getDatabase(dbPath));
      add('database', 'ok', 'reachable');
      add('migrations', pending.length ? 'warn' : 'ok', pending.length ? `${pending.length} pending: run mayo db:migrate` : 'up to date');
    } catch (err) {
      add('database', 'fail', err instanceof Error ? err.message.split('\n')[0]! : String(err));
    }
  }
  const { getHostingChecks } = await import('./services/system/hosting.js');
  for (const c of getHostingChecks()) add(c.setting ? `${c.name} (${c.setting})` : c.name, c.status, c.detail);
  const { getSecurityChecks } = await import('./services/system/diagnostics.js');
  for (const c of getSecurityChecks(baseDir)) add(c.name, c.status, c.detail);
  return { ok: !checks.some((c) => c.status === 'fail'), checks };
}

const EXIT_CODES_HELP =
  'Exit codes: 0 done, 1 failed, 2 usage mistake (unknown command or flag), 3 doctor found a failure, 4 confirmation needed (add --yes).';

export async function runCli(argv: string[], options: CliOptions = {}): Promise<string> {
  const baseDir = options.baseDir ?? getSiteDir();
  const dbPath =
    options.dbPath ?? process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
  const [command, ...rest] = argv;
  let args = rest;

  if (!command || command === '--help' || command === '-h' || command === 'help') {
    const topic = command === 'help' ? args.find((a) => !a.startsWith('-')) : args.find((a) => !a.startsWith('-'));
    if (topic) return helpFor(topic) ?? `No help for '${topic}'. Run mayo --help.`;
    return ['mayo CLI', 'Commands:', ...HELP_LINES, '', EXIT_CODES_HELP].join('\n');
  }

  if (command === '--version' || command === '-v') {
    if (args.length) throw new CliError(2, `'--version' takes no arguments. Run "mayo --help" for usage.`);
    const { getMayoVersion } = await import('./config/version.js');
    return `mayo ${getMayoVersion()}`;
  }

  if (args.includes('--help') || args.includes('-h')) {
    return helpFor(command) ?? `No help for '${command}'. Run mayo --help.`;
  }

  if (!(command in CLI_COMMANDS)) {
    const near = command.startsWith('-') ? null : closestCommand(command);
    throw new CliError(
      2,
      command.startsWith('-')
        ? `Unknown option '${command}'. Run "mayo --help" for usage.`
        : `Unknown command '${command}'.${near ? ` Did you mean '${near}'?` : ''} Run "mayo --help" for usage.`
    );
  }
  validateFlags(command, args);
  // A bare '--' ends flag parsing; the rest are positional even when they start with '-'.
  if (!CLI_COMMANDS[command]!.passthrough && args.includes('--')) {
    args = [...args];
    args.splice(args.indexOf('--'), 1);
  }

  if (command === 'doctor') {
    const report = await runDoctor(baseDir, dbPath);
    const text = args.includes('--json')
      ? JSON.stringify(report, null, 2)
      : report.checks.map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`).join('\n');
    if (!report.ok) {
      process.exitCode = 3;
    }
    return text;
  }

  if (command === 'diagnostics') {
    const [{ getMayoVersion }, { buildDiagnosticsBundle }] = await Promise.all([import('./config/version.js'), import('./services/system/diagnostics.js')]);
    const report = await runDoctor(baseDir, dbPath);
    return buildDiagnosticsBundle({ version: getMayoVersion(), checks: report.checks });
  }

  if (command === 'start') {
    // mayo start --port 5000  (or --port=5000): overrides PORT for this run.
    const portIdx = args.findIndex((a) => a === '--port' || a.startsWith('--port='));
    if (portIdx >= 0) {
      const raw = args[portIdx]!.includes('=') ? args[portIdx]!.split('=')[1] : args[portIdx + 1];
      const port = parsePort(raw ?? '');
      if (port === null) throw new Error(`Invalid port "${raw ?? ''}". Use a number from 1 to 65535, e.g. mayo start --port 5000`);
      process.env.PORT = String(port);
    }
    if (options.baseDir) process.env.MAYO_SITE_DIR = options.baseDir;
    applyProductionDefault(baseDir);
    if (options.dbPath) process.env.DATABASE_PATH = options.dbPath;
    // An installed site runs under the supervisor so it can update and recover on its own (see services/system/updater).
    const launch = await import('./services/system/updater/launch.js');
    if (launch.shouldSupervise(baseDir)) {
      process.exit(await launch.superviseStart(baseDir, ['start', ...args]));
    }
    const { startServer } = await import('./server.js');
    await startServer();
    return 'Server started';
  }

  if (command === 'dev') {
    process.env.NODE_ENV = 'development';
    return runCli(['start', ...args], options);
  }

  if (command === 'plugin:run') {
    const [slug, name, ...rest] = args;
    if (!slug || !name) throw new Error('Usage: mayo plugin:run <slug> <command> [args...]');
    if (!existsSync(join(baseDir, 'data', 'installed.lock'))) throw new Error('This site is not set up yet.');
    const [{ getDatabase }, { activatePluginRuntime, deactivatePluginRuntime, syncPluginsWithDatabase }, { pluginEngine }, { commandFilterName }] = await Promise.all([
      database(),
      import('./services/plugins/plugin-loader.js'),
      import('./services/plugins/plugin-engine.js'),
      import('./services/shared/security-scanner.js'),
    ]);
    const { db } = getDatabase(dbPath);
    const plugin = (await syncPluginsWithDatabase(db, baseDir)).find((p) => p.manifest.slug === slug);
    if (!plugin) throw new Error(`Plugin "${slug}" is not installed.`);
    if (!plugin.isActive) throw new Error(`Plugin "${slug}" is not active. Activate it in Admin → Plugins first.`);
    if (!(plugin.manifest.permissions ?? []).includes('cli:commands')) throw new Error(`Plugin "${slug}" does not provide commands (permission cli:commands).`);
    // An active plugin's manifest permissions are the ones the admin approved (re-upload deactivates).
    await activatePluginRuntime(db, plugin, () => undefined);
    try {
      const out = await pluginEngine.filters.apply(commandFilterName(slug, name), null, { args: rest.slice(0, 50).map((a) => String(a).slice(0, 1000)) });
      if (out === null || out === undefined) throw new Error(`Plugin "${slug}" has no command "${name}".`);
      return String(out);
    } finally {
      await deactivatePluginRuntime(slug);
    }
  }

  if (command === 'models:sync') {
    if (!existsSync(join(baseDir, 'data', 'installed.lock'))) {
      throw new Error('This site is not set up yet. Start Mayo and finish the setup wizard first.');
    }
    const { getDatabase } = await database();
    const { describeModelSync, syncModelFiles } = await import('./services/schema/model-files.js');
    const report = await syncModelFiles(getDatabase(dbPath), baseDir, { confirm: args.includes('--confirm') });
    const problems = describeModelSync(report);
    const summary = `Models from models/: ${report.applied.length ? `applied ${report.applied.join(', ')}` : 'nothing to apply'}.`;
    if (report.errors.length > 0) throw new Error([summary, ...problems].join('\n'));
    return [summary, ...problems].join('\n');
  }

  if (command === 'make:model' && args.includes('--file')) {
    const name = args.find((a) => !a.startsWith('-')) ?? '';
    const slug = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    const { isValidIdentifier, MODEL_FIELD_TYPES } = await import('./services/schema/model-service.js');
    if (!isValidIdentifier(slug)) throw new Error(`Invalid model name '${name}'. Use letters and numbers, e.g. Product or blog_author (at most 24 characters).`);
    const file = join(baseDir, 'models', `${slug}.ts`);
    if (existsSync(file) && !args.includes('--force')) throw new Error(`${file} already exists. Use --force to overwrite it.`);
    const definition = { slug, label: flagValue(args, 'label') ?? titleCase(slug), publicRead: args.includes('--public'), fields: modelFieldsFromFlag(args, MODEL_FIELD_TYPES) };
    const body = [
      "import { defineModel } from 'mayocms';",
      '',
      '// Code-owned model: Mayo applies this file at startup (and on save in development).',
      '// Removing or renaming a field waits for "mayo models:sync --confirm".',
      `export default defineModel(${JSON.stringify(definition, null, 2)});`,
      '',
    ].join('\n');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body, 'utf8');
    return `Created ${file}`;
  }

  if (command === 'migrate' || command === 'db:migrate') {
    const { getDatabase } = await database();
    const { runDialectMigrations } = await import('./db/migrate.js');
    const { runSiteMigrations } = await import('./services/db/site-migrations.js');
    const connection = getDatabase(dbPath);
    await runDialectMigrations(connection);
    const site = await runSiteMigrations(connection, join(baseDir, 'migrations'));
    return [
      `Migrations applied successfully to ${connection.sqlite ? dbPath : connection.dialect}`,
      ...(site.length ? [`Site migrations applied: ${site.join(', ')}`] : []),
    ].join('\n');
  }

  if (command === 'db:seed') {
    // The site's own sample data (seeders/*.sql). Not for a live site: --force is needed in production.
    const only = args.find((a) => !a.startsWith('-'));
    let envFile = '';
    try {
      envFile = readFileSync(join(baseDir, '.env'), 'utf8');
    } catch {
      /* no .env file */
    }
    const live = (process.env.NODE_ENV ?? /^\s*NODE_ENV\s*=\s*["']?(\w+)/m.exec(envFile)?.[1]) === 'production';
    if (live && !args.includes('--force')) {
      throw new Error('db:seed adds sample data and is refused when NODE_ENV=production. Add --force if you really want it.');
    }
    const { getDatabase } = await database();
    const { runSiteSeeders } = await import('./services/db/site-seeders.js');
    const ran = await runSiteSeeders(getDatabase(dbPath), join(baseDir, 'seeders'), only);
    return ran.length ? `Seeders run: ${ran.join(', ')}` : 'No seeders found. Create one with "mayo make:seed <name>".';
  }

  if (command === 'secrets:rotate') {
    const { getDatabase } = await database();
    const { rotateSecrets } = await import('./services/ai/secret-rotation.js');
    const report = await rotateSecrets(getDatabase(dbPath));
    if (report.unreadable.length) throw new Error(`Re-sealed ${report.rotated} secret(s), but could not open: ${report.unreadable.join(', ')}. Set MAYO_SECRET_KEY_PREVIOUS to the key they were sealed with and run again.`);
    return `Re-sealed ${report.rotated} secret(s) under the current MAYO_SECRET_KEY. You can now remove MAYO_SECRET_KEY_PREVIOUS.`;
  }

  if (command === 'config:export' || command === 'config:import' || command === 'config:reset') {
    const { getDatabase } = await database();
    const transfer = await import('./services/system/settings-transfer.js');
    const db = getDatabase(dbPath).db;
    if (command === 'config:export') {
      const text = `${JSON.stringify(await transfer.exportSettings(db), null, 2)}\n`;
      const file = args.find((a) => !a.startsWith('-'));
      if (!file) return text.trimEnd();
      writeFileSync(resolve(baseDir, file), text);
      return `Settings written to ${file} (secrets are never included).`;
    }
    if (command === 'config:reset') {
      if (!args.includes('--force')) throw new Error('config:reset puts every setting back to its default. Add --force to do it (the settings history keeps a way back).');
      const result = await transfer.resetSettings(db, null);
      return `Settings reset to defaults (${result.diff.length} changed; account passwords forgotten).`;
    }
    const file = args.find((a) => !a.startsWith('-'));
    if (!file) throw new Error('Usage: mayo config:import <file> [--dry-run]');
    const raw: unknown = JSON.parse(readFileSync(resolve(baseDir, file), 'utf8'));
    if (args.includes('--dry-run')) {
      const { diff } = await transfer.previewSettingsImport(db, raw);
      return diff.length ? diff.map((d) => `${d.scope}:${d.key}: ${JSON.stringify(d.from)} -> ${JSON.stringify(d.to)}`).join('\n') : 'Nothing would change.';
    }
    const result = await transfer.importSettings(db, raw, null);
    const skipped = result.skippedLocked.length ? ` Skipped (set in the environment): ${result.skippedLocked.join(', ')}.` : '';
    return `Imported settings (${result.diff.length} changed).${skipped}`;
  }

  if (command === 'routes:list') {
    // Same table as GET /api/v1/routes/table. Loading the site routes file
    // (as server startup does) fills the developer patterns; plugin pages
    // only exist in the running server, so they are not listed here.
    const { loadSiteRoutes } = await import('./site-app.js');
    await loadSiteRoutes(baseDir);
    const { listAllRoutes } = await import('./services/routes/route-table.js');
    let conn: DatabaseConnection | undefined;
    if (process.env.DATABASE_URL || existsSync(dbPath)) {
      const { getDatabase } = await database();
      conn = getDatabase(dbPath);
    }
    const table = await listAllRoutes(conn ? { conn } : {});
    if (args.includes('--json')) return JSON.stringify(table, null, 2);
    const lines = table.items.map((r) => {
      const name = r.name ? ` ${r.name}` : '';
      const owner = r.owner ? ` ${r.owner}` : '';
      const shadow = r.shadowedBy ? `  [shadowed by ${r.shadowedBy}]` : '';
      return `${r.method} ${r.path} (${r.source})${name}${owner}${shadow}`;
    });
    lines.push(`${table.items.length} routes, ${table.conflicts.length} shadowed. Plugin pages: GET /api/v1/routes/table on the running site.`);
    return lines.join('\n');
  }

  if (command === 'db:status') {
    const { getDatabase } = await database();
    const { pendingMigrations } = await import('./db/migrate.js');
    const connection = getDatabase(dbPath);
    const pending = await pendingMigrations(connection);
    if (args.includes('--json')) {
      if (pending.length) process.exitCode = 1;
      return JSON.stringify({ upToDate: pending.length === 0, pending, database: connection.sqlite ? dbPath : connection.dialect }, null, 2);
    }
    if (pending.length) {
      throw new Error(`${pending.length} pending migration(s): ${pending.join(', ')}. Run "mayo db:migrate".`);
    }
    return `Database is up to date (${connection.sqlite ? dbPath : connection.dialect}).`;
  }

  if (command === 'db:switch') {
    const to = flagValue(args, 'to');
    const force = args.includes('--force');
    let target: SwitchTarget;
    if (to === 'postgres' || to === 'mysql') {
      const url = flagValue(args, 'url');
      if (!url) throw new Error(`Usage: mayo db:switch --to ${to} --url ${to === 'mysql' ? 'mysql://user:pass@host:3306/db' : 'postgres://user:pass@host:5432/db'} [--force]`);
      target = { client: to, url };
    } else if (to === 'sqlite') {
      const path = flagValue(args, 'path');
      target = { client: 'sqlite', path: path ? resolve(baseDir, path) : join(baseDir, 'data', 'mayo.db') };
    } else {
      throw new Error('Usage: mayo db:switch --to postgres|mysql --url <url> | --to sqlite [--path <file>] [--force]');
    }
    let counts: Record<string, number>;
    const { getDatabase, closeDatabase } = await database();
    const { switchDatabase, planSwitch } = await import('./services/db/db-switch.js');
    if (args.includes('--dry-run')) {
      try {
        const plan = await planSwitch(getDatabase(dbPath), target);
        const total = Object.values(plan.counts).reduce((a, b) => a + b, 0);
        return [
          `Dry run: ${total} rows in ${Object.keys(plan.counts).length} tables would be copied to ${target.client}. Nothing was changed.`,
          plan.targetHasData
            ? 'The target already has Mayo data: db:switch would stop unless you add --force (which replaces it).'
            : 'The target is empty and can be reached.',
        ].join('\n');
      } finally {
        closeDatabase();
      }
    }
    await confirmDestructive(command, args, options);
    try {
      counts = await switchDatabase(getDatabase(dbPath), target, { force });
    } finally {
      closeDatabase();
    }
    updateEnvFile(
      baseDir,
      target.client !== 'sqlite'
        ? { DATABASE_CLIENT: target.client, DATABASE_URL: target.url }
        : { DATABASE_CLIENT: 'sqlite', DATABASE_URL: null, DATABASE_PATH: flagValue(args, 'path') ?? null }
    );
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return [
      `Copied ${total} rows in ${Object.keys(counts).length} tables to ${target.client}; row counts match.`,
      `Updated ${join(baseDir, '.env')}: the site now uses ${target.client}. Restart Mayo.`,
      'Your own tables from migrations/ are not copied: run "mayo db:migrate" on the new database.',
    ].join('\n');
  }

  if (command === 'make:controller' || command === 'make:middleware' || command === 'make:view' || command === 'make:migration' || command === 'make:seed') {
    const name = args.find((a) => !a.startsWith('-')) ?? '';
    return makeSiteFile(baseDir, command, name, args.includes('--force'));
  }

  if (command === 'user:create') {
    const positional = args.filter((a) => !a.startsWith('--'));
    const roleFlag = args.find((a) => a.startsWith('--role='));
    const [login, email] = positional;
    const roleId = roleFlag ? roleFlag.slice('--role='.length).trim() : 'subscriber';
    if (!login || !email) {
      throw new Error('Usage: user:create <login> <email> [--role=<role>]');
    }
    const generatedPassword = randomBytes(12).toString('base64url');
    const { hashPassword } = await import('./services/auth/password.js');
    const { getDatabase, execRun, users } = await database();
    const passwordHash = await hashPassword(generatedPassword);
    const { db } = getDatabase(dbPath);
    const nowIso = new Date().toISOString();
    await execRun(db.insert(users)
      .values({
        id: randomUUID(),
        username: login.trim(),
        email: email.trim().toLowerCase(),
        passwordHash,
        displayName: login.trim(),
        roleId,
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      }));
    return `Created user '${login.trim()}' (${roleId}). Generated password: ${generatedPassword}`;
  }

  if (command === 'user:reset-password') {
    const fromStdin = args.includes('--stdin');
    const [username, argPassword] = args.filter((a) => a !== '--stdin');
    // `--stdin` reads the password from standard input, so it never reaches the shell history or the process list.
    const givenPassword = fromStdin ? firstLine(await (options.readStdin ?? readAllStdin)()) : argPassword;
    // Without a password (neither given nor piped) one is generated and printed.
    const generated = givenPassword === undefined;
    const newPassword = givenPassword ?? randomBytes(12).toString('base64url');
    if (!username || newPassword.length < 8) {
      throw new Error('Usage: user:reset-password <username> [newPassword | --stdin] (min 8 chars)');
    }
    const { hashPassword } = await import('./services/auth/password.js');
    const { getDatabase, execGet, execRun, users, sessions, eq } = await database();
    const { db } = getDatabase(dbPath);
    const user = await execGet(db.select().from(users).where(eq(users.username, username)));
    if (!user) {
      throw new Error(`User '${username}' not found.`);
    }
    const passwordHash = await hashPassword(newPassword);
    await execRun(db.update(users)
      .set({ passwordHash, updatedAt: new Date().toISOString() })
      .where(eq(users.id, user.id)));
    // Sign the user out everywhere, like the emailed reset link does (the old password may be known to someone else).
    await execRun(db.delete(sessions).where(eq(sessions.userId, user.id)));
    return generated ? `Password reset for user '${username}'. New password: ${newPassword}` : `Password reset for user '${username}'.`;
  }

  if (command === 'user:reset-2fa') {
    const [username] = args;
    if (!username) throw new Error('Usage: user:reset-2fa <username>');
    const { getDatabase, execGet, execRun, users, sessions, eq } = await database();
    const { disableTotp } = await import('./services/auth/totp-service.js');
    const { db } = getDatabase(dbPath);
    const user = await execGet(db.select().from(users).where(eq(users.username, username)));
    if (!user) throw new Error(`User '${username}' not found.`);
    await disableTotp(db, user.id);
    // Sign the user out everywhere: a session on the lost (maybe stolen) device must not outlive its second factor.
    await execRun(db.delete(sessions).where(eq(sessions.userId, user.id)));
    return `Two-factor authentication turned off for user '${username}'. They can sign in with their password and set it up again.`;
  }

  if (command === 'user:unlock') {
    const [username] = args;
    if (!username) throw new Error('Usage: user:unlock <username>');
    const { getDatabase, execGet, users, eq } = await database();
    const { db } = getDatabase(dbPath);
    const user = await execGet(db.select().from(users).where(eq(users.username, username)));
    if (!user) throw new Error(`User '${username}' not found.`);
    const { getSharedState } = await import('./services/shared/shared-state.js');
    const { clearTotpFailures } = await import('./services/auth/totp-service.js');
    // Same keys the login route counts under: the typed username and the email address, lower-cased.
    for (const id of new Set([user.username, user.email])) {
      if (id) await getSharedState().take('login', `acct:${String(id).trim().toLowerCase()}`);
    }
    await clearTotpFailures(user.id);
    return `Sign-in attempts cleared for user '${username}'. (Shared state is process-local unless the site runs in database mode.)`;
  }

  if (command === 'privacy:export' || command === 'privacy:erase') {
    const email = args.find((a) => !a.startsWith('--')) ?? '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`Usage: ${command} <email>${command === 'privacy:erase' ? ' --yes' : ''}`);
    const { getDatabase } = await database();
    const { db } = getDatabase(dbPath);
    const privacy = await import('./services/privacy/personal-data.js');
    if (command === 'privacy:export') return JSON.stringify(await privacy.exportPersonalData(db, email), null, 2);
    if (!args.includes('--yes')) throw new Error('Erasing cannot be undone. Run again with --yes to anonymise this person.');
    const r = await privacy.erasePersonalData(db, email);
    return `Erased ${r.email}: account anonymised: ${r.userAnonymised ? 'yes' : 'no account'}, comments anonymised: ${r.commentsAnonymised}, form submissions deleted: ${r.formSubmissionsDeleted}, sessions revoked: ${r.sessionsRevoked}.`;
  }

  if (command === 'make:theme' || command === 'make:plugin' || command === 'themes:new') {
    return runCli([command === 'make:plugin' ? 'scaffold:plugin' : 'scaffold:theme', ...args], options);
  }

  if (command === 'themes:validate' || command === 'theme:validate') {
    const dirArg = args.find((a) => !a.startsWith('-'));
    if (!dirArg) throw new Error('Usage: mayo themes:validate <dir>');
    const themeDir = resolve(dirArg);
    const manifestPath = join(themeDir, 'theme.json');
    if (!existsSync(manifestPath)) throw new Error(`theme.json not found in ${themeDir}`);
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { throw new Error('theme.json is not valid JSON'); }
    const { validateThemeManifest } = await import('./services/themes/theme-manifest.js');
    const report = validateThemeManifest(raw);
    if (!report.manifest) throw new Error(`Invalid theme.json: ${report.errors.join('; ')}`);
    const warnings = [...report.warnings];
    const m = report.manifest;
    const has404 = m.type === 'astro'
      ? ['templates/404.astro', 'pages/404.astro'].some((f) => existsSync(join(themeDir, f)))
      : m.type === 'template' ? existsSync(join(themeDir, '404.html')) : true;
    if (!has404) warnings.push('no 404 template: visitors who open a missing page get the default theme\'s 404 page');
    for (const shot of m.screenshots ?? []) {
      if (!existsSync(join(themeDir, shot))) warnings.push(`screenshot "${shot}" is listed in theme.json but the file is missing`);
    }
    // External resources: the public CSP allows images only from the site itself by default,
    // so a hot-linked file usually shows as broken. Name the host, not the whole address.
    const hosts = new Set<string>();
    const scan = (dir: string, depth: number) => {
      if (depth > 6) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) scan(full, depth + 1);
        else if (entry.isFile() && /\.(html|htm|css|astro)$/i.test(entry.name)) {
          const text = readFileSync(full, 'utf8');
          for (const match of text.matchAll(/(?:src|href)\s*=\s*["']https?:\/\/([^/"'\s]+)|url\(\s*["']?https?:\/\/([^/"')\s]+)/gi)) {
            hosts.add((match[1] ?? match[2])!.toLowerCase());
          }
        }
      }
    };
    scan(themeDir, 0);
    for (const host of [...hosts].sort()) warnings.push(`external resource from ${host}: the site content policy may block it; ship the file inside the theme instead`);
    return [`Theme '${m.slug}' ${m.version} (${m.type}) is valid.`, ...warnings.map((w) => `Warning: ${w}`)].join('\n');
  }

  if (command === 'make:model' && args.includes('--table')) {
    // Model Builder model: a real table, REST API and admin screens (not a post type).
    const slug = (args[0] ?? '').trim().toLowerCase();
    const { createModel, MODEL_FIELD_TYPES } = await import('./services/schema/model-service.js');
    const fields = modelFieldsFromFlag(args, MODEL_FIELD_TYPES);
    if (!existsSync(join(baseDir, 'data', 'installed.lock'))) {
      throw new Error('This site is not set up yet. Start Mayo and finish the setup wizard first.');
    }
    const { getDatabase } = await database();
    const { writeSiteAgentsFile } = await import('./services/ai/site-context.js');
    const model = await createModel(
      getDatabase(dbPath),
      {
        slug,
        label: flagValue(args, 'label') ?? titleCase(slug),
        publicRead: args.includes('--public'),
        fields,
      },
      { actor: 'cli' }
    );
    await writeSiteAgentsFile(getDatabase(dbPath), baseDir, { onlyIfExists: true });
    return [
      `Created model '${model.slug}' (table m_${model.slug}) with ${model.fields.length} field(s).`,
      `Admin: /admin/data/${model.slug}   API: /api/v1/models/${model.slug}`,
      'Run "generate:types" to refresh TypeScript types.',
    ].join('\n');
  }

  if (command === 'make:model') {
    const slug = validateSlug(args[0] ?? '');
    const flag = (name: string) => {
      const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
      if (i < 0) return undefined;
      return args[i]!.includes('=') ? args[i]!.slice(args[i]!.indexOf('=') + 1) : args[i + 1];
    };
    const fields = parseFieldSpecs(flag('fields') ?? '');
    if (!existsSync(join(baseDir, 'data', 'installed.lock'))) {
      throw new Error('This site is not set up yet. Start Mayo and finish the setup wizard first.');
    }
    const { getDatabase } = await database();
    const { addCustomField, registerPostType } = await import('./services/schema/schema-service.js');
    const { writeSiteAgentsFile } = await import('./services/ai/site-context.js');
    const { db } = getDatabase(dbPath);
    const singular = titleCase(slug);
    const cpt = await registerPostType(db, {
      slug,
      singularName: singular,
      pluralName: flag('plural') ?? `${singular}s`,
      hasArchive: true,
    });
    for (const [i, f] of fields.entries()) {
      await addCustomField(db, cpt.id, { ...f, fieldLabel: titleCase(f.fieldKey), sortOrder: i });
    }
    await writeSiteAgentsFile(getDatabase(dbPath), baseDir, { onlyIfExists: true });
    return [
      `Created model '${slug}' with ${fields.length} field(s)${fields.length ? `: ${fields.map((f) => `${f.fieldKey} (${f.fieldType}${f.isRequired ? ', required' : ''})`).join(', ')}` : ''}.`,
      `Admin: /admin/content/${slug}   API: /api/v1/content/${slug}   Public archive: /${slug}`,
      'Run "generate:types" to refresh TypeScript types.',
    ].join('\n');
  }

  if (command === 'scaffold:theme') {
    const isAstro = args.includes('--astro');
    const rawSlug = args.find((a) => !a.startsWith('-')) ?? '';
    const slug = validateSlug(rawSlug);
    const themeDir = resolve(baseDir, 'themes', slug);
    if (existsSync(themeDir)) {
      throw new Error(`Theme directory already exists: ${themeDir}`);
    }
    const files = isAstro ? starterAstroThemeFiles(slug) : starterThemeFiles(slug);
    for (const [file, body] of Object.entries(files)) {
      const target = join(themeDir, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body);
    }
    return `Scaffolded ${isAstro ? 'Astro ' : ''}theme '${slug}' at ${themeDir}`;
  }

  if (command === 'theme:build') {
    const outIdx = args.findIndex((a) => a === '--out');
    const outArg = outIdx >= 0 ? args[outIdx + 1] : undefined;
    const dirArg = args.find((a, idx) => !a.startsWith('-') && idx !== outIdx + 1);
    if (!dirArg) {
      throw new Error('Usage: mayo theme:build <dir> [--out <file.zip>]');
    }
    const themeDir = resolve(dirArg);
    const manifestPath = join(themeDir, 'theme.json');
    if (!existsSync(manifestPath)) {
      throw new Error(`theme.json not found in ${themeDir}`);
    }
    const rawManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const slug = validateSlug(String(rawManifest.slug ?? ''));
    const outZipPath = resolve(outArg ?? `${slug}.zip`);

    const tempSiteDir = mkdtempSync(join(tmpdir(), 'mayo-cli-build-'));
    try {
      mkdirSync(join(tempSiteDir, 'node_modules'), { recursive: true });
      symlinkSync(
        PACKAGE_DIR,
        join(tempSiteDir, 'node_modules', 'mayocms'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      const { buildAstroTheme } = await import('./services/themes/astro-theme-builder.js');
      const { sampleContentZipEntry } = await import('./services/themes/sample-content.js');
      // Checked before the build, so a broken sample file fails here, not on the owner's site.
      const sampleEntry = sampleContentZipEntry(themeDir, slug);
      const { default: AdmZip } = await import('adm-zip');
      const build = await buildAstroTheme(themeDir, slug, { siteDir: tempSiteDir });
      const distDir = join(build.dir, 'dist');
      const zip = new AdmZip();

      const addDir = (dir: string, prefix: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          const rel = `${prefix}/${entry.name}`;
          if (entry.isDirectory()) {
            addDir(full, rel);
          } else if (entry.isFile()) {
            zip.addFile(rel, readFileSync(full));
          }
        }
      };

      addDir(distDir, slug);
      const ssrManifest = {
        ...rawManifest,
        slug,
        type: 'astro-ssr',
        entry: 'server/entry.mjs',
      };
      zip.addFile(`${slug}/theme.json`, Buffer.from(`${JSON.stringify(ssrManifest, null, 2)}\n`, 'utf8'));
      if (sampleEntry) zip.addFile(sampleEntry.name, sampleEntry.data);
      mkdirSync(dirname(outZipPath), { recursive: true });
      zip.writeZip(outZipPath);
      return `Built Astro SSR theme '${slug}' -> ${outZipPath}`;
    } finally {
      rmSync(tempSiteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  if (command === 'plugin:check' || command === 'theme:check') {
    const kind = command === 'plugin:check' ? 'plugin' : 'theme';
    const dirArg = args.find((a) => !a.startsWith('-'));
    if (!dirArg) throw new Error(`Usage: mayo ${command} <dir> [--json]`);
    const { checkPluginPackage, checkThemePackage, formatPackageCheck } = await import('./services/plugins/package-check.js');
    const report = kind === 'plugin' ? checkPluginPackage(dirArg) : checkThemePackage(dirArg);
    if (args.includes('--json')) {
      if (!report.ok) throw new Error(JSON.stringify(report, null, 2));
      return JSON.stringify(report, null, 2);
    }
    if (!report.ok) throw new Error(formatPackageCheck(report));
    return formatPackageCheck(report);
  }

  if (command === 'plugin:pack' || command === 'theme:pack' || command === 'themes:pack') {
    const kind = command === 'plugin:pack' ? 'plugin' : 'theme';
    const outIdx = args.findIndex((a) => a === '--out');
    const outArg = outIdx >= 0 ? args[outIdx + 1] : undefined;
    const dirArg = args.find((a, idx) => !a.startsWith('-') && (outIdx < 0 || idx !== outIdx + 1));
    if (!dirArg || (outIdx >= 0 && !outArg)) {
      throw new Error(`Usage: mayo ${command} <dir> [--out <file.zip>]`);
    }
    const sourceDir = resolve(dirArg);
    const manifestPath = join(sourceDir, `${kind}.json`);
    if (!existsSync(manifestPath)) {
      throw new Error(`${kind}.json not found in ${sourceDir}`);
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    if (kind === 'theme') {
      const { validateThemeManifest } = await import('./services/themes/theme-manifest.js');
      const report = validateThemeManifest(manifest);
      if (!report.manifest) throw new Error(`Invalid theme.json: ${report.errors.join('; ')}`);
    }
    const slug = validateSlug(String(manifest.slug ?? ''));
    // Pack only what the installer would accept (#137): same check as plugin:check / theme:check.
    const { checkPluginPackage, checkThemePackage, formatPackageCheck } = await import('./services/plugins/package-check.js');
    const report = kind === 'plugin' ? checkPluginPackage(sourceDir) : checkThemePackage(sourceDir);
    if (!report.ok) throw new Error(formatPackageCheck(report));
    const outZipPath = resolve(outArg ?? `${slug}.zip`);
    const { default: AdmZip } = await import('adm-zip');
    const zip = new AdmZip();
    let count = 0;
    // Files go under <slug>/ like the marketplace ZIPs. Dot files (.git, .env), node_modules and
    // symlinks are left out so secrets and links outside the folder never end up in a package.
    const addDir = (dir: string, prefix: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (full === outZipPath) continue;
        const rel = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
          addDir(full, rel);
        } else if (entry.isFile()) {
          zip.addFile(rel, readFileSync(full));
          count += 1;
        }
      }
    };
    addDir(sourceDir, slug);
    mkdirSync(dirname(outZipPath), { recursive: true });
    zip.writeZip(outZipPath);
    const sha256 = createHash('sha256').update(readFileSync(outZipPath)).digest('hex');
    return [`Packed ${kind} '${slug}' (${count} files) -> ${outZipPath}`, `sha256 ${sha256}`, ...report.warnings.map((w) => `  warning: ${w}`)].join('\n');
  }

  if (command === 'scaffold:plugin') {
    const slug = validateSlug(args[0] ?? '');
    const pluginDir = resolve(baseDir, 'plugins', slug);
    if (existsSync(pluginDir)) {
      throw new Error(`Plugin directory already exists: ${pluginDir}`);
    }
    mkdirSync(pluginDir, { recursive: true });
    for (const [file, body] of Object.entries(starterPluginFiles(slug))) writeFileSync(join(pluginDir, file), body);
    return `Scaffolded plugin '${slug}' at ${pluginDir}`;
  }

  if (command === 'generate:types') {
    const { getDatabase, execAll, customPostTypes, customFieldDefinitions } = await database();
    const { listModels, modelTypesSource } = await import('./services/schema/model-service.js');
    const { db } = getDatabase(dbPath);
    const cpts = await execAll(db.select().from(customPostTypes));
    const fields = await execAll(db.select().from(customFieldDefinitions));
    const fieldMap = new Map<string, typeof fields>();
    for (const f of fields) {
      const list = fieldMap.get(f.postTypeId) ?? [];
      list.push(f);
      fieldMap.set(f.postTypeId, list);
    }

    const typeMap: Record<string, string> = {
      text: 'string',
      textarea: 'string',
      date: 'string',
      image: 'string',
      media: 'string',
      select: 'string',
      multiselect: 'string[]',
      relation: 'string | string[]',
      repeater: 'Array<Record<string, unknown>>',
      json: 'unknown',
      number: 'number',
      boolean: 'boolean',
    };

    const lines: string[] = [
      '/* Auto-generated by `mayo generate:types` — do not edit manually */',
      '',
    ];

    for (const cpt of cpts) {
      const pascal =
        cpt.slug
          .split(/[^a-zA-Z0-9]+/)
          .filter(Boolean)
          .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
          .join('') + 'Content';
      const cptFields = fieldMap.get(cpt.id) ?? [];
      lines.push(`export interface ${pascal} {`);
      lines.push(`  id: string;`);
      lines.push(`  slug: string;`);
      lines.push(`  title: string;`);
      lines.push(`  status: 'draft' | 'published' | 'scheduled' | 'archived' | 'trash';`);
      lines.push(`  customFields: {`);
      for (const f of cptFields) {
        const tsType = typeMap[f.fieldType] ?? 'unknown';
        lines.push(`    ${JSON.stringify(f.fieldKey)}${f.isRequired ? '' : '?'}: ${tsType};`);
      }
      lines.push(`  };`);
      lines.push(`}`);
      lines.push('');
    }

    const outDir = resolve(baseDir, 'src', 'types');
    mkdirSync(outDir, { recursive: true });
    const outFile = join(outDir, 'mayo-content.d.ts');
    writeFileSync(outFile, lines.join('\n'), 'utf8');
    const models = await listModels(getDatabase(dbPath));
    const modelsFile = join(baseDir, 'models', 'mayo-models.d.ts');
    mkdirSync(dirname(modelsFile), { recursive: true });
    writeFileSync(modelsFile, modelTypesSource(models), 'utf8');
    return [
      `Generated TypeScript definitions for ${cpts.length} post types at ${outFile}`,
      `Generated TypeScript definitions for ${models.length} models at ${modelsFile}`,
    ].join('\n');
  }

  if (command === 'ai:context') {
    if (!existsSync(join(baseDir, 'data', 'installed.lock'))) {
      throw new Error('This site is not set up yet. Start Mayo and finish the setup wizard first.');
    }
    const { getDatabase } = await database();
    const { writeSiteAgentsFile } = await import('./services/ai/site-context.js');
    const file = join(baseDir, 'AGENTS.md');
    const result = await writeSiteAgentsFile(getDatabase(dbPath), baseDir);
    if (result === 'hand-written') {
      throw new Error(`${file} exists and was not generated by Mayo, so it was not changed. Rename or delete it, then run ai:context again.`);
    }
    return `Wrote ${file}. It is refreshed automatically when models, post types, plugins or themes change.`;
  }

  /** The CLI acts as `--user <login>` or the first super admin. */
  const cliUser = async (conn: DatabaseConnection) => {
    const { execGet, users, eq } = await database();
    const { getPermissionsForRole } = await import('./services/auth/auth-service.js');
    const login = flagValue(args, 'user');
    const row = await execGet(
      login
        ? conn.db.select().from(users).where(eq(users.username, login))
        : conn.db.select().from(users).where(eq(users.roleId, 'super-admin')).orderBy(users.createdAt)
    );
    if (!row || row.status !== 'active') throw new Error(login ? `No active user '${login}'.` : 'No super admin found. Use --user <login>.');
    return { id: row.id, username: row.username, email: row.email, displayName: row.displayName, avatarUrl: row.avatarUrl ?? null, roleId: row.roleId, permissions: await getPermissionsForRole(conn.db, row.roleId) };
  };

  if (command === 'ai:tool' || command === 'ai:tools' || command === 'ai:call') {
    const name = args.find((a, i) => !a.startsWith('-') && !['--json', '--user'].includes(args[i - 1] ?? ''));
    await import('./services/ai/builtin-tools.js');
    const { listTools } = await import('./services/ai/tool-registry.js');
    if (command === 'ai:call' && !name) throw new Error('Usage: mayo ai:call <name> [--json \'{...}\'] [--user <login>] [--ai]');
    if (!name || command === 'ai:tools') return listTools().map((t) => `${t.name}\t${t.kind}\t${t.permission ?? 'signed-in'}\t${t.description}`).join('\n');
    const { getDatabase } = await database();
    const { invokeTool } = await import('./services/ai/ai-gateway.js');
    const conn = getDatabase(dbPath);
    let input: unknown = {};
    try {
      input = JSON.parse(flagValue(args, 'json') ?? '{}');
    } catch {
      throw new Error('--json must be valid JSON, e.g. --json \'{"limit":5}\'');
    }
    const user = await cliUser(conn);
    const result = await invokeTool({ conn, db: conn.db, user, siteDir: baseDir, ai: args.includes('--ai'), via: 'cli' }, name, input);
    return JSON.stringify(result, null, 2);
  }

  if (command === 'ai:proposals' || command === 'ai:policy' || command === 'ai:audit') {
    const { getDatabase } = await database();
    const conn = getDatabase(dbPath);
    const limit = Math.min(200, Math.max(1, Number(flagValue(args, 'limit') ?? 50) || 50));
    if (command === 'ai:proposals') {
      const { listProposals } = await import('./services/ai/proposals.js');
      const status = flagValue(args, 'status') ?? 'pending';
      const { items, total } = await listProposals(conn, { status: status === 'all' ? undefined : status, limit });
      if (args.includes('--json')) return JSON.stringify({ items, total }, null, 2);
      if (!items.length) return `No ${status} AI proposals.`;
      return items
        .map((pr) => `${pr.id}\t${pr.status}\t${pr.tool}\t${pr.target}\tby ${pr.authorName ?? pr.authorId} via ${pr.via}\texpires ${pr.expiresAt.slice(0, 10)}`)
        .join('\n');
    }
    if (command === 'ai:audit') {
      const { listAudit } = await import('./services/ai/ai-gateway.js');
      const { items, total } = await listAudit(conn, { limit });
      if (args.includes('--json')) return JSON.stringify({ items, total }, null, 2);
      if (!items.length) return 'No AI audit entries yet.';
      return items.map((e) => `${e.createdAt}\t${e.outcome}\t${e.tool}\t${e.username ?? e.userId} via ${e.via}${e.detail ? `\t${e.detail}` : ''}`).join('\n');
    }
    const { getAiPolicy, setAiPolicy, POLICY_MODES } = await import('./services/ai/ai-gateway.js');
    const mode = args.find((a) => !a.startsWith('-'));
    if (mode) {
      if (!(POLICY_MODES as readonly string[]).includes(mode)) {
        throw new Error(`Usage: mayo ai:policy [${POLICY_MODES.join('|')}]`);
      }
      const current = await getAiPolicy(conn);
      const policy = await setAiPolicy(conn, { site: mode, roles: current.roles });
      return `AI policy site mode is now '${policy.site}'. Role overrides: ${JSON.stringify(policy.roles)}`;
    }
    const policy = await getAiPolicy(conn);
    if (args.includes('--json')) return JSON.stringify(policy, null, 2);
    return `AI policy: site mode '${policy.site}' (off, read, proposals, direct). Role overrides: ${JSON.stringify(policy.roles)}`;
  }

  if (command === 'ai') {
    const prompt = args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '--user');
    if (!prompt?.trim()) throw new Error('Usage: mayo ai "<prompt>" [--user <login>] [--json]');
    const { getDatabase } = await database();
    const { runAssistant } = await import('./services/ai/assistant.js');
    const conn = getDatabase(dbPath);
    const result = await runAssistant(conn, baseDir, await cliUser(conn), [{ role: 'user', content: prompt }], { via: 'cli' });
    if (args.includes('--json')) return JSON.stringify(result, null, 2);
    return [
      result.answer,
      ...result.proposals.map((p) => `Proposal ${p.id}: ${p.tool} → ${p.target} (approve in Admin → AI Proposals)`),
    ].join('\n');
  }

  if (command === 'marketplace:keygen') {
    const { generateMarketplaceKeypair } = await import('./services/marketplace/package-signing.js');
    const pair = generateMarketplaceKeypair(args[0]);
    return [
      `Key id: ${pair.keyId}`,
      `Public key entry for MAYO_MARKETPLACE_KEYS: ${pair.keyId}:${pair.publicKey}`,
      'Private key (save it to a file and keep it secret):',
      pair.privateKeyPem.trimEnd(),
    ].join('\n');
  }

  if (command === 'marketplace:sign') {
    const keyIdx = args.indexOf('--key');
    const keyFile = keyIdx >= 0 ? args[keyIdx + 1] : undefined;
    const zipFile = args.find((a, i) => !a.startsWith('--') && i !== keyIdx + 1);
    if (!zipFile || !keyFile) throw new Error('Usage: mayo marketplace:sign <zip> --key <private-key-file>');
    const { signMarketplacePackage } = await import('./services/marketplace/package-signing.js');
    const signed = signMarketplacePackage(readFileSync(resolve(zipFile)), readFileSync(resolve(keyFile), 'utf8'));
    return [`sha256: ${signed.sha256}`, `signature: ${signed.signature}`].join('\n');
  }

  if (command === 'marketplace:sign-entry') {
    const keyIdx = args.indexOf('--key');
    const keyFile = keyIdx >= 0 ? args[keyIdx + 1] : undefined;
    const entryFile = args.find((a, i) => !a.startsWith('--') && i !== keyIdx + 1);
    if (!entryFile || !keyFile) throw new Error('Usage: mayo marketplace:sign-entry <entry.json> --key <private-key-file>');
    const { signCatalogEntry } = await import('./services/marketplace/package-signing.js');
    const { MarketplaceItemSchema } = await import('./services/marketplace/marketplace-service.js');
    // Sites check the entry after the catalogue schema fills in its defaults (author, price, tags ...) and drops
    // unknown fields, so sign exactly that form; a short entry.json then verifies too.
    const parsed = MarketplaceItemSchema.safeParse(JSON.parse(readFileSync(resolve(entryFile), 'utf8')));
    if (!parsed.success) {
      throw new Error(`Invalid catalogue entry: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'entry'}: ${i.message}`).join('; ')}`);
    }
    return `metaSignature: ${signCatalogEntry(parsed.data as Record<string, unknown>, readFileSync(resolve(keyFile), 'utf8'))}`;
  }

  if (command === 'backup:create' || command === 'backup') {
    const { getDatabase } = await database();
    const { getBackupsDir } = await import('./services/db/backup-service.js');
    const { createSiteBackup } = await import('./services/db/logical-backup.js');
    const backup = await createSiteBackup(getDatabase(dbPath), { backupsDir: getBackupsDir(baseDir) });
    return `Created backup ${backup.fileName} (${backup.sizeBytes} bytes)`;
  }

  if (command === 'backup:list') {
    const { getBackupsDir, listDatabaseBackups } = await import('./services/db/backup-service.js');
    const items = listDatabaseBackups(getBackupsDir(baseDir));
    if (args.includes('--json')) return JSON.stringify({ backups: items }, null, 2);
    if (items.length === 0) return 'No backups found.';
    return items.map((b) => `${b.fileName}\t${b.sizeBytes} bytes\t${b.createdAt}`).join('\n');
  }

  if (command === 'db:rollback') {
    await confirmDestructive(command, args, options);
    // Undoes the newest migration, only when it ships a .down.sql. A backup is taken first.
    const { getDatabase } = await database();
    const { getBackupsDir } = await import('./services/db/backup-service.js');
    const { createSiteBackup } = await import('./services/db/logical-backup.js');
    const { rollbackLastMigration } = await import('./db/migrate.js');
    const connection = getDatabase(dbPath);
    const tag = await rollbackLastMigration(connection, {}, async () => {
      await createSiteBackup(connection, { backupsDir: getBackupsDir(baseDir) });
    });
    return `Undid migration ${tag}. Start the older Mayo version now.`;
  }

  if (command === 'backup:restore') {
    const [fileName] = args;
    if (!fileName) {
      throw new Error('Usage: mayo backup:restore <fileName>');
    }
    await confirmDestructive(command, args, options);
    const { getDatabase } = await database();
    const { getBackupsDir } = await import('./services/db/backup-service.js');
    const { restoreSiteBackup } = await import('./services/db/logical-backup.js');
    const { recordAudit, restoreKeepingAudit } = await import('./services/audit/audit-log-service.js');
    const db = () => getDatabase(dbPath).db;
    const result = await restoreKeepingAudit(db, () => restoreSiteBackup(getDatabase(dbPath), { fileName, dbPath, backupsDir: getBackupsDir(baseDir) }));
    await recordAudit(db(), { actorId: null, action: 'backup.restored', targetType: 'backup', targetId: result.restoredFrom, details: { via: 'command line' } });
    return `Restored database from ${result.restoredFrom}`;
  }

  if (command === 'backup:bundle' || command === 'backup:bundle-check' || command === 'backup:bundle-restore') {
    // Whole-site bundle: database backup + media, themes, plugins, config, with a manifest. The
    // passphrase (optional, 8+ characters) comes from MAYO_BACKUP_PASSPHRASE, never from the command line.
    const [folder] = args;
    if (!folder) throw new Error(`Usage: mayo ${command} <folder>`);
    const passphrase = process.env.MAYO_BACKUP_PASSPHRASE || undefined;
    const bundle = await import('./services/db/backup-bundle.js');
    if (command === 'backup:bundle-check') {
      const m = await bundle.checkBackupBundle(resolve(folder));
      return `Bundle is whole: ${m.parts.length} parts${m.encrypted ? ', locked' : ''}.`;
    }
    const { getBackupsDir } = await import('./services/db/backup-service.js');
    if (command === 'backup:bundle') {
      const { getDatabase } = await database();
      const { createSiteBackup } = await import('./services/db/logical-backup.js');
      const backupsDir = getBackupsDir(baseDir);
      const made = await createSiteBackup(getDatabase(dbPath), { backupsDir });
      const r = await bundle.createBackupBundle({ siteDir: baseDir, outDir: resolve(folder), databaseBackup: join(backupsDir, made.fileName), passphrase });
      return `Bundle written to ${resolve(folder)}: database + ${r.files} files${passphrase ? ', locked' : ''}. Keep the passphrase safe.`;
    }
    await confirmDestructive(command, args, options);
    const m = await bundle.checkBackupBundle(resolve(folder));
    const dbPart = m.parts.find((p) => p.name === bundle.BUNDLE_DATABASE_PART);
    const ext = dbPart ? extname(dbPart.file.replace(/\.enc$/, '')) : '.bak';
    const backupsDir = getBackupsDir(baseDir);
    mkdirSync(backupsDir, { recursive: true });
    const name = `bundle-restored-${Date.now()}${ext}`;
    const r = await bundle.restoreBackupBundle({ bundleDir: resolve(folder), siteDir: baseDir, databaseDest: join(backupsDir, name), passphrase });
    return `Restored ${r.files} files. The database backup is saved as ${name}: run "backup:restore ${name}" to use it.`;
  }

  if (command === 'update:check' || command === 'update' || command === 'update:status' || command === 'update:rollback') {
    const updater = await import('./services/system/updater/service.js');
    const engine = await import('./services/system/updater/updater.js');
    const { UpdateError } = await import('./services/system/updater/manifest.js');
    const { getMayoVersion } = await import('./config/version.js');
    const current = getMayoVersion();
    const dbBackupTools = async () => {
      const { getDatabase } = await database();
      const { getBackupsDir } = await import('./services/db/backup-service.js');
      const logical = await import('./services/db/logical-backup.js');
      return { db: getDatabase(dbPath), backupsDir: getBackupsDir(baseDir), logical };
    };
    try {
      if (command === 'update:status') {
        const state = engine.readUpdateState(baseDir);
        const snaps = engine.listSnapshots(baseDir);
        if (args.includes('--json')) {
          return JSON.stringify({ version: current, state, snapshots: snaps }, null, 2);
        }
        return [
          `Mayo ${current}. Update state: ${state.status}${state.to ? ` (${state.from} -> ${state.to})` : ''}${state.message ? `: ${state.message}` : ''}`,
          snaps.length ? 'Earlier versions you can go back to:' : 'No earlier versions are kept yet.',
          ...snaps.map((x) => `  ${x.id}\tversion ${x.from}\t${new Date(x.createdAt).toISOString()}`),
        ].join('\n');
      }
      if (command === 'update:check') {
        const r = await updater.checkForRelease({ currentVersion: current });
        return r.status === 'up-to-date' ? `Mayo ${current} is up to date.` : `Mayo ${r.manifest.version} is available (you have ${current}).\n${r.manifest.notes}\nRun: mayo update`;
      }
      if (command === 'update:rollback') {
        const [snapshotId] = args.filter((a) => !a.startsWith('--'));
        if (!snapshotId) throw new Error('Usage: mayo update:rollback <snapshot> [--files-only]. See: mayo update:status');
        await confirmDestructive(command, args, options);
        const filesOnly = args.includes('--files-only');
        const t = filesOnly ? null : await dbBackupTools();
        await engine.rollbackTo({
          siteDir: baseDir,
          snapshotId,
          restoreDatabase: t ? async (fileName) => void (await t.logical.restoreSiteBackup(t.db, { fileName, dbPath, backupsDir: t.backupsDir })) : null,
          runNpm: engine.defaultNpmRunner,
        });
        const after = engine.readUpdateState(baseDir);
        const note = after.history.at(-1)?.event === 'packages-not-restored' ? ` ${after.message}` : '';
        return `Rolled back. ${filesOnly ? 'Files only; the database was kept.' : 'The database was restored from before the update.'}${note} Restart Mayo now.`;
      }
      await confirmDestructive(command, args, options);
      const r = await updater.runUpdate({
        currentVersion: current,
        siteDir: baseDir,
        backupDatabase: async () => {
          const t = await dbBackupTools(); // opened only now, after the site has been checked
          const b = await t.logical.createSiteBackup(t.db, { backupsDir: t.backupsDir });
          return { fileName: b.fileName };
        },
      });
      return r.status === 'up-to-date' ? `Mayo ${current} is up to date.` : `Updated to ${r.version}. Restart Mayo to finish; it rolls back by itself if the new version does not start.`;
    } catch (err) {
      if (err instanceof UpdateError) throw new Error(err.message);
      throw err;
    }
  }

  throw new CliError(2, `Unknown command '${command}'. Run "mayo --help" for usage.`);
}

const resolvedArgv1 =
  typeof process !== 'undefined' && Array.isArray(process.argv) && process.argv[1]
    ? (() => {
        try {
          return realpathSync(process.argv[1]);
        } catch {
          return process.argv[1];
        }
      })()
    : '';

const isDirectExecution =
  resolvedArgv1.endsWith('cli.js') || resolvedArgv1.endsWith('cli.ts');

if (isDirectExecution) {
  // .env and mayo.config.* first, so commands use the site's database settings.
  loadSiteConfig(getSiteDir())
    .then(() => runCli(process.argv.slice(2)))
    .then((output) => {
      console.log(output);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(err instanceof CliError ? err.exitCode : 1);
    });
}
