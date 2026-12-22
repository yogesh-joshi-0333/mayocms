import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A new session starts from AGENTS.md (CLAUDE.md imports it) and docs/TASKS.md. If those pointers break, the next
// agent starts without knowing what to do, so they are checked like code.
const repo = resolve(import.meta.dirname, '../../../..');
const read = (file: string) => readFileSync(join(repo, file), 'utf8');

describe('agent start-up docs', () => {
  const agents = read('AGENTS.md');
  const tasks = read('docs/TASKS.md');

  it('CLAUDE.md loads AGENTS.md, and AGENTS.md sends the agent to the task queue', () => {
    expect(read('CLAUDE.md')).toContain('@AGENTS.md');
    expect(agents).toContain('Start here');
    expect(agents).toContain('docs/TASKS.md');
    expect(agents).toContain('/next-task');
  });

  it('every repository file linked from AGENTS.md exists', () => {
    const links = [...agents.matchAll(/\]\((?!https?:|#)([^)#\s]+)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(5);
    expect(links.filter((link) => !existsSync(join(repo, link)))).toEqual([]);
  });

  it('the task queue keeps the sections an agent relies on', () => {
    for (const heading of ['## How to pick work', '## Rules for every task', '## Ready now', '## Waiting on the owner', "## Needs the owner's PC"]) {
      expect(tasks).toContain(heading);
    }
    expect(tasks).toMatch(/Last updated: \d{4}-\d{2}-\d{2}/);
    expect(tasks).toMatch(/### R\d+\./); // at least one numbered Ready task
  });

  it('the /next-task command exists and points at the queue', () => {
    const command = read('.claude/commands/next-task.md');
    expect(command).toContain('docs/TASKS.md');
    expect(command).toContain('Ready now');
  });

  it('keeps private material out of the public queue', () => {
    expect(tasks).not.toMatch(/sk_(live|test)_|whsec_|-----BEGIN|dodo_live_key|\.pem\b/i);
  });
});
