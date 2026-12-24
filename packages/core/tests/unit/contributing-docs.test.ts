import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// R3: CONTRIBUTING.md has a section for plugin and theme authors whose links and CLI commands are real,
// and the issue templates "plugin request" and "theme request" exist with valid front matter.
const repo = resolve(import.meta.dirname, '../../../..');
const contributing = readFileSync(join(repo, 'CONTRIBUTING.md'), 'utf8');
const cliSource = readFileSync(join(repo, 'packages', 'core', 'src', 'server', 'cli.ts'), 'utf8');

function section(md: string, heading: string): string {
  const start = md.indexOf(`## ${heading}\n`);
  if (start < 0) return '';
  const next = md.indexOf('\n## ', start + 3);
  return next < 0 ? md.slice(start) : md.slice(start, next);
}

function frontMatter(file: string): Record<string, string> {
  const text = readFileSync(file, 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  return Object.fromEntries(
    m[1].split('\n').map((line) => {
      const i = line.indexOf(':');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
  );
}

describe('CONTRIBUTING for plugin and theme authors', () => {
  const authors = section(contributing, 'Plugin and theme authors');

  it('has the section with the author workflow', () => {
    expect(authors).not.toBe('');
    for (const word of ['scaffold:plugin', 'scaffold:theme', 'plugin:pack', 'theme:pack', 'theme:build', 'marketplace:sign', 'mayocms/testing', 'free-plugins/', 'free-themes/']) {
      expect(authors).toContain(word);
    }
  });

  it('links only to files that exist', () => {
    const links = [...authors.matchAll(/\]\(([^)#]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThanOrEqual(8);
    for (const link of links) {
      expect(existsSync(join(repo, ...link.split('/'))), link).toBe(true);
    }
  });

  it('names only CLI commands the CLI has', () => {
    const commands = [...authors.matchAll(/(?:npm run cli -- |npx mayo )([a-z]+:[a-z-]+)/g)].map((m) => m[1]);
    expect(commands.length).toBeGreaterThanOrEqual(4);
    for (const command of commands) expect(cliSource, command).toContain(`command === '${command}'`);
  });
});

describe('issue templates for plugin and theme requests', () => {
  const dir = join(repo, '.github', 'ISSUE_TEMPLATE');

  it.each([
    ['plugin_request.md', 'Plugin request', '[Plugin]: '],
    ['theme_request.md', 'Theme request', '[Theme]: '],
  ])('%s has name, about, title and label', (file, name, title) => {
    const path = join(dir, file);
    expect(existsSync(path), file).toBe(true);
    const meta = frontMatter(path);
    expect(meta.name).toBe(name);
    expect(meta.about?.length).toBeGreaterThan(10);
    expect(meta.title).toBe(title);
    expect(meta.labels).toMatch(/request$/);
    expect(dirname(path)).toBe(dir);
  });
});
