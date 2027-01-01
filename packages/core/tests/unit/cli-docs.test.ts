import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLI_COMMANDS, runCli } from '../../src/server/cli.js';

// The CLI reference page must list every command `mayo --help` prints.
const repo = resolve(import.meta.dirname, '../../../..');
const doc = readFileSync(join(repo, 'docs', 'site', 'src', 'content', 'docs', 'reference', 'cli.mdx'), 'utf8');

describe('CLI reference docs', () => {
  it('documents every namespaced command from --help', async () => {
    const help = await runCli(['--help']);
    // Command names start the usage column or follow "| " / "(or " (not field examples like price:number).
    const columns = help.match(/^ {2}\S[^\n]*/gm)!.map((line) => line.trim().split(/\s{2,}/)[0]!);
    const commands = [...new Set(columns.flatMap((col) => [...col.matchAll(/(?:^|\| |\(or )([a-z]+:[a-z0-9-]+)/g)].map((m) => m[1]!)))];
    expect(commands.length).toBeGreaterThan(20);
    const missing = commands.filter((c) => !doc.includes('`' + c));
    expect(missing).toEqual([]);
    // Every command --help prints must also be runnable (in the registry).
    expect(commands.filter((c) => !(c in CLI_COMMANDS))).toEqual([]);
  });

  it('shows user:reset-password with an optional password or --stdin, as the CLI does', () => {
    expect(doc).toContain('`user:reset-password <username> [newPassword \\| --stdin]`');
  });

  it('documents every registered command, including ones without a colon (task 186)', () => {
    const missing = Object.keys(CLI_COMMANDS).filter((c) => !doc.includes('`' + c));
    expect(missing).toEqual([]);
  });

  it('documents every flag a command accepts (task 186)', () => {
    const flags = new Set(Object.values(CLI_COMMANDS).flatMap((spec) => Object.keys(spec.flags ?? {})));
    expect(flags.size).toBeGreaterThan(20);
    expect([...flags].filter((f) => !doc.includes('--' + f))).toEqual([]);
  });
});
