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
import { hashPassword } from './services/auth/password.js';
import { disableTotp } from './services/auth/totp-service.js';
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
      '  migrate                                       Run pending SQLite migrations',
      '  user:create <login> <email> [--role=<role>]   Create user with generated password',
      '  user:reset-password <username> <newPassword>  Reset a user password',
      '  user:reset-2fa <username>                     Turn off two-factor login (lost phone)',
      '  scaffold:theme <slug>                         Create a new theme starter',
      '  scaffold:plugin <slug>                        Create a new plugin starter',
      '  generate:types                                Generate TS types for custom post types',
    ].join('\n');
  }

  if (command === 'start') {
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

  if (command === 'scaffold:theme') {
    const slug = validateSlug(args[0] ?? '');
    const themeDir = resolve(baseDir, 'themes', slug);
    if (existsSync(themeDir)) {
      throw new Error(`Theme directory already exists: ${themeDir}`);
    }
    mkdirSync(join(themeDir, 'layouts'), { recursive: true });
    mkdirSync(join(themeDir, 'components'), { recursive: true });
    writeFileSync(
      join(themeDir, 'theme.json'),
      JSON.stringify(
        {
          name: slug,
          slug,
          version: '1.0.0',
          description: `Custom Mayo theme: ${slug}`,
          author: 'Developer',
          supports: ['menus', 'featured-images', 'seo'],
        },
        null,
        2
      )
    );
    writeFileSync(
      join(themeDir, 'style.css'),
      `:root { --ap-primary: #2563eb; }\nbody { font-family: system-ui, sans-serif; margin: 0; }\n`
    );
    writeFileSync(
      join(themeDir, 'layouts', 'ThemeLayout.astro'),
      `---\ninterface Props { title?: string }\nconst { title = 'Mayo' } = Astro.props;\n---\n<!doctype html>\n<html lang="en">\n  <head><meta charset="UTF-8" /><title>{title}</title></head>\n  <body><slot /></body>\n</html>\n`
    );
    return `Scaffolded theme '${slug}' at ${themeDir}`;
  }

  if (command === 'scaffold:plugin') {
    const slug = validateSlug(args[0] ?? '');
    const pluginDir = resolve(baseDir, 'plugins', slug);
    if (existsSync(pluginDir)) {
      throw new Error(`Plugin directory already exists: ${pluginDir}`);
    }
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify(
        {
          name: slug,
          slug,
          version: '1.0.0',
          description: `Custom Mayo plugin: ${slug}`,
          author: 'Developer',
          entry: 'index.cjs',
          apiPrefix: `/api/ext/${slug}`,
        },
        null,
        2
      )
    );
    writeFileSync(
      join(pluginDir, 'index.cjs'),
      `/**\n * Mayo Plugin: ${slug}\n */\nmodule.exports = {\n  register(ctx) {\n    ctx.hooks.on('save_post', (payload) => {\n      console.log('[${slug}] post saved:', payload?.postId);\n    });\n    ctx.filters.on('wp_head', (html) => html + '<!-- ${slug} active -->');\n    if (ctx.router) {\n      ctx.router.get('/health', (_req, res) => res.json({ plugin: '${slug}', ok: true }));\n    }\n  },\n};\n`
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
