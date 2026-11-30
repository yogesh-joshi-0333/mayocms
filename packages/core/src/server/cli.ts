#!/usr/bin/env node
/**
 * @module cli.ts
 * @description Mayo Developer & Admin CLI.
 * Commands:
 *   - migrate
 *   - user:reset-password <username> <newPassword>
 *   - user:reset-2fa <username>
 *   - scaffold:theme <slug>
 *   - scaffold:plugin <slug>
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDatabase } from './db/client.js';
import { execAll, execGet, execRun } from './db/async-adapter.js';
import { runMigrations } from './db/migrate.js';
import { customFieldDefinitions, customPostTypes, users } from './db/schema.js';
import { startServer } from './server.js';
import { parsePort } from './listen.js';
import { hashPassword } from './services/auth/password.js';
import { disableTotp } from './services/auth/totp-service.js';
import { addCustomField, registerPostType } from './services/schema/schema-service.js';
import {
  createDatabaseBackup,
  getBackupsDir,
  listDatabaseBackups,
  restoreDatabaseBackup,
} from './services/db/backup-service.js';
import { getSiteDir } from './config/paths.js';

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
export function parseFieldSpecs(spec: string): FieldSpec[] {
  if (!spec.trim()) return [];
  return spec.split(',').map((raw) => {
    const m = /^\s*([a-z][a-z0-9_]*)\s*:\s*([a-z]+)\s*(?:\(([^)]*)\))?\s*(!)?\s*$/.exec(raw);
    if (!m) throw new Error(`Invalid field "${raw.trim()}". Use name:type, e.g. price:number or size:select(s|m|l).`);
    const [, fieldKey, type, opts, required] = m;
    if (!(FIELD_TYPES as readonly string[]).includes(type!)) {
      throw new Error(`Unknown field type "${type}" in "${raw.trim()}". Types: ${FIELD_TYPES.join(', ')}.`);
    }
    const options = opts?.split('|').map((o) => o.trim()).filter(Boolean);
    if ((type === 'select' || type === 'multiselect') && !options?.length) {
      throw new Error(`Field "${fieldKey}" needs options, e.g. ${fieldKey}:${type}(a|b|c).`);
    }
    return { fieldKey: fieldKey!, fieldType: type as FieldSpec['fieldType'], isRequired: Boolean(required), ...(options?.length ? { options } : {}) };
  });
}

const titleCase = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Minimal page skeleton for the HTML template theme scaffold. */
function themePage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <link rel="stylesheet" href="/theme-assets/style.css" />
  </head>
  <body>
    <header>
      <strong>{{siteTitle}}</strong>
      <nav>{{navigation}}</nav>
    </header>
    <main>
      ${body}
    </main>
    <footer>Powered by Mayo</footer>
  </body>
</html>
`;
}

export async function runCli(
  argv: string[],
  options: { baseDir?: string; dbPath?: string } = {}
): Promise<string> {
  const baseDir = options.baseDir ?? getSiteDir();
  const dbPath =
    options.dbPath ?? process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
  const [command, ...args] = argv;

  if (!command || command === '--help' || command === '-h') {
    return [
      'mayo CLI',
      'Commands:',
      '  start                                         Run pending migrations and start server',
      '  start [--port <n>]                            Start the server (asks for another port if it is busy)',
      '  migrate                                       Run pending SQLite migrations',
      '  user:create <login> <email> [--role=<role>]   Create user with generated password',
      '  user:reset-password <username> <newPassword>  Reset a user password',
      '  user:reset-2fa <username>                     Turn off two-factor login (lost phone)',
      '  make:model <slug> [--fields "price:number!,size:select(s|m|l)"] [--plural Products]\n                                                Create a content type (model) with fields',
      '  make:theme <slug> | make:plugin <slug>        Same as scaffold:theme / scaffold:plugin',
      '  scaffold:theme <slug>                         Create a new theme starter',
      '  scaffold:plugin <slug>                        Create a new plugin starter',
      '  generate:types                                Generate TS types for custom post types',
    ].join('\n');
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
    if (options.dbPath) process.env.DATABASE_PATH = options.dbPath;
    await startServer();
    return 'Server started';
  }

  if (command === 'migrate') {
    const { db } = getDatabase(dbPath);
    runMigrations(db);
    return `Migrations applied successfully to ${dbPath}`;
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
    const [username, newPassword] = args;
    if (!username || !newPassword || newPassword.length < 8) {
      throw new Error('Usage: user:reset-password <username> <newPassword (min 8 chars)>');
    }
    const { db } = getDatabase(dbPath);
    const user = await execGet(db.select().from(users).where(eq(users.username, username)));
    if (!user) {
      throw new Error(`User '${username}' not found.`);
    }
    const passwordHash = await hashPassword(newPassword);
    await execRun(db.update(users)
      .set({ passwordHash, updatedAt: new Date().toISOString() })
      .where(eq(users.id, user.id)));
    return `Password reset for user '${username}'.`;
  }

  if (command === 'user:reset-2fa') {
    const [username] = args;
    if (!username) throw new Error('Usage: user:reset-2fa <username>');
    const { db } = getDatabase(dbPath);
    const user = await execGet(db.select().from(users).where(eq(users.username, username)));
    if (!user) throw new Error(`User '${username}' not found.`);
    await disableTotp(db, user.id);
    return `Two-factor authentication turned off for user '${username}'. They can sign in with their password and set it up again.`;
  }

  if (command === 'make:theme' || command === 'make:plugin') {
    return runCli([command === 'make:theme' ? 'scaffold:theme' : 'scaffold:plugin', ...args], options);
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
    return [
      `Created model '${slug}' with ${fields.length} field(s)${fields.length ? `: ${fields.map((f) => `${f.fieldKey} (${f.fieldType}${f.isRequired ? ', required' : ''})`).join(', ')}` : ''}.`,
      `Admin: /admin/content/${slug}   API: /api/v1/content/${slug}   Public archive: /${slug}`,
      'Run "generate:types" to refresh TypeScript types.',
    ].join('\n');
  }

  if (command === 'scaffold:theme') {
    const slug = validateSlug(args[0] ?? '');
    const themeDir = resolve(baseDir, 'themes', slug);
    if (existsSync(themeDir)) {
      throw new Error(`Theme directory already exists: ${themeDir}`);
    }
    mkdirSync(join(themeDir, 'assets'), { recursive: true });
    const files: Record<string, string> = {
      'theme.json': `${JSON.stringify({ slug, name: slug, version: '1.0.0', description: `Custom Mayo theme: ${slug}`, author: 'Developer', type: 'template' }, null, 2)}\n`,
      'index.html': themePage('{{siteTitle}}', '<p class="tagline">{{siteTagline}}</p>\n      {{content}}'),
      'post.html': themePage('{{pageTitle}} · {{siteTitle}}', '{{content}}'),
      'archive.html': themePage('{{pageTitle}} · {{siteTitle}}', '<h1>{{pageTitle}}</h1>\n      {{content}}'),
      'assets/style.css': `:root { --accent: #2563eb; }\nbody { font-family: system-ui, sans-serif; margin: 0; color: #111827; }\nheader, main, footer { max-width: 760px; margin: 0 auto; padding: 1rem; }\nnav a { margin-right: 1rem; color: var(--accent); }\n`,
      'README.md': `# ${slug}\n\nAn HTML template theme for Mayo.\n\n- \`index.html\` is required; \`post.html\` and \`archive.html\` are optional (fallback: \`index.html\`).\n- Placeholders: \`{{siteTitle}}\`, \`{{siteTagline}}\`, \`{{brandName}}\`, \`{{primaryColor}}\`, \`{{pageTitle}}\`, \`{{navigation}}\`, \`{{content}}\`.\n- Files in \`assets/\` are served at \`/theme-assets/\`.\n- Activate it in Admin → Themes, or zip this folder and upload it.\n\nReference: docs/extension-api.md (Themes).\n`,
    };
    for (const [file, body] of Object.entries(files)) writeFileSync(join(themeDir, file), body);
    return `Scaffolded theme '${slug}' at ${themeDir}`;
  }

  if (command === 'scaffold:plugin') {
    const slug = validateSlug(args[0] ?? '');
    const pluginDir = resolve(baseDir, 'plugins', slug);
    if (existsSync(pluginDir)) {
      throw new Error(`Plugin directory already exists: ${pluginDir}`);
    }
    mkdirSync(pluginDir, { recursive: true });
    const manifest = {
      slug,
      name: slug,
      version: '1.0.0',
      description: `Custom Mayo plugin: ${slug}`,
      author: 'Developer',
      entry: 'index.cjs',
      // Every capability must be declared; the admin approves this list on activation.
      permissions: ['hooks:save_post', 'hooks:the_content', 'rest:register'],
    };
    writeFileSync(join(pluginDir, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(
      join(pluginDir, 'index.cjs'),
      `// @ts-check\n/**\n * Mayo plugin: ${slug}\n * Runs in a sandboxed process; see docs/extension-api.md for ctx, hooks and permissions.\n * Editor autocomplete and type checks come from 'mayocms/plugin'.\n */\n/** @type {import('mayocms/plugin').MayoPlugin} */\nmodule.exports = {\n  register(ctx) {\n    // Action: react to events (permission: hooks:save_post)\n    ctx.hooks.on('save_post', async (payload) => {\n      console.log('[${slug}] post saved:', payload.postId);\n    });\n\n    // Filter: change content before it is shown (permission: hooks:the_content)\n    ctx.filters.on('the_content', async (html) => html);\n\n    // REST route: GET /api/v1/${slug}/hello (permission: rest:register)\n    const router = ctx.createRouter();\n    router.get('/hello', (_req, res) => res.json({ plugin: '${slug}', ok: true }));\n    ctx.mountApiRouter('/', router);\n  },\n};\n`
    );
    writeFileSync(
      join(pluginDir, 'README.md'),
      `# ${slug}\n\nA Mayo plugin.\n\n1. Edit \`index.cjs\`; declare every capability you use in \`plugin.json\` → \`permissions\`.\n2. Activate it in Admin → Plugins (you approve its permissions).\n3. Test: \`GET /api/v1/${slug}/hello\`.\n4. To share or sell it, zip this folder and upload it in Admin → Plugins.\n\nReference: docs/extension-api.md (Plugins).\n`
    );
    return `Scaffolded plugin '${slug}' at ${pluginDir}`;
  }

  if (command === 'generate:types') {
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
    return `Generated TypeScript definitions for ${cpts.length} post types at ${outFile}`;
  }

  if (command === 'backup:create') {
    const { sqlite } = getDatabase(dbPath);
    const backup = await createDatabaseBackup({
      sqlite,
      backupsDir: getBackupsDir(baseDir),
    });
    return `Created backup ${backup.fileName} (${backup.sizeBytes} bytes)`;
  }

  if (command === 'backup:list') {
    const items = listDatabaseBackups(getBackupsDir(baseDir));
    if (items.length === 0) return 'No backups found.';
    return items.map((b) => `${b.fileName}\t${b.sizeBytes} bytes\t${b.createdAt}`).join('\n');
  }

  if (command === 'backup:restore') {
    const [fileName] = args;
    if (!fileName) {
      throw new Error('Usage: mayo backup:restore <fileName>');
    }
    const result = await restoreDatabaseBackup({
      fileName,
      dbPath,
      backupsDir: getBackupsDir(baseDir),
    });
    return `Restored database from ${result.restoredFrom}`;
  }

  throw new Error(`Unknown command '${command}'. Run --help for usage.`);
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
  runCli(process.argv.slice(2))
    .then((output) => {
      console.log(output);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
